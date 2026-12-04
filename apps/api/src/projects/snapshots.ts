import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { ApiError, notFound } from '../errors.js';
import { authenticateProjectSync } from './pairings.js';
import type { SnapshotStorage } from './snapshot-storage.js';

const projectParams = z.object({ projectId: z.string().uuid() }).strict();
const snapshotParams = z.object({ projectId: z.string().uuid(), snapshotId: z.string().uuid() }).strict();
const fileEntry = z.object({ path: z.string().min(1).max(512), size: z.number().int().min(0).max(1_000_000), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const excludedEntry = z.object({ path: z.string().min(1).max(512), reason: z.enum(['excluded-directory', 'credential-or-private-key', 'symlink-not-uploaded']) }).strict();
const manifestSchema = z.object({
  version: z.literal(1), files: z.array(fileEntry).max(500), exclusions: z.array(excludedEntry).max(2000),
  excludedPatterns: z.array(z.string().min(1).max(128)).min(1).max(50),
}).strict();
const snapshotSchema = z.object({
  manifest: manifestSchema,
  files: z.array(z.object({ path: z.string().min(1).max(512), contentBase64: z.string() }).strict()).max(500),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const object=value as Record<string,unknown>;
    return `{${Object.keys(object).sort().map((key)=>`${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const pathSafe = (path: string) => !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') && path.split('/').every((part) => part && part !== '.' && part !== '..');
const excluded = (path: string) => path.split('/').some((part) => ['.git','node_modules','.next','dist','coverage','.turbo','.ssh'].includes(part)) || /(^|\/)\.env(?:\..*)?$/i.test(path) || /(^|\/)(?:id_rsa|id_ed25519|id_ecdsa)$/i.test(path) || /\.(?:pem|key|p12|pfx|p8|jks)$/i.test(path);

function verifySnapshot(input: z.infer<typeof snapshotSchema>): Buffer {
  const { manifest, files, digest } = input;
  if (sha256(canonicalJson(manifest)) !== digest) throw new ApiError(400, 'snapshot_digest_mismatch', 'The snapshot manifest digest is invalid.');
  if (manifest.files.length !== files.length) throw new ApiError(400, 'snapshot_manifest_mismatch', 'The snapshot files do not match the manifest.');
  const seen = new Set<string>();
  let totalBytes = 0;
  const byPath = new Map(files.map((file) => [file.path, file.contentBase64]));
  if (byPath.size !== files.length) throw new ApiError(400, 'snapshot_manifest_mismatch', 'The snapshot contains duplicate paths.');
  for (let index=0; index<manifest.files.length; index+=1) {
    const metadata=manifest.files[index]!;
    const payload=files[index]!;
    if (!pathSafe(metadata.path) || excluded(metadata.path) || seen.has(metadata.path) || metadata.path !== payload.path) throw new ApiError(400, 'unsafe_snapshot_path', 'The snapshot manifest contains an unsafe or excluded path.');
    seen.add(metadata.path);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.contentBase64)) throw new ApiError(400, 'invalid_snapshot_content', 'A snapshot file is not valid base64.');
    const content=Buffer.from(payload.contentBase64,'base64');
    if (content.toString('base64') !== payload.contentBase64 || content.length !== metadata.size || sha256(content) !== metadata.sha256) throw new ApiError(400, 'snapshot_file_mismatch', 'A snapshot file does not match its declared size and digest.');
    totalBytes+=content.length;
    if(totalBytes>10_000_000) throw new ApiError(413,'snapshot_too_large','The snapshot exceeds the 10 MB limit.');
  }
  for (const item of manifest.exclusions) if (!pathSafe(item.path)) throw new ApiError(400,'unsafe_snapshot_path','The exclusion manifest contains an unsafe path.');
  return Buffer.from(JSON.stringify({ manifest, files, digest }), 'utf8');
}

export function registerSnapshotRoutes(app: FastifyInstance, pool: Pool, storage?: SnapshotStorage): void {
  app.post('/v1/projects/:projectId/snapshots', async (request, reply) => {
    if (!storage) throw new ApiError(503, 'snapshot_storage_unavailable', 'Encrypted snapshot storage is not configured.');
    const { projectId } = projectParams.parse(request.params);
    const principal = await authenticateProjectSync(request, pool, projectId);
    const input = snapshotSchema.parse(request.body);
    const plaintext = verifySnapshot(input);
    const existing = await pool.query(
      `SELECT id, digest, created_at FROM agentseal.snapshots WHERE project_id=$1 AND tenant_id=$2 AND digest=$3`,
      [projectId, principal.tenant_id, input.digest],
    );
    if (existing.rowCount === 1) return reply.code(200).send({ snapshot: existing.rows[0], duplicate: true });
    const id=randomUUID();
    const stored=await storage.write(id,plaintext);
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const inserted=await client.query(
        `INSERT INTO agentseal.snapshots(id,tenant_id,project_id,digest,manifest,encrypted_path,ciphertext_sha256,byte_count,created_by)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING id,project_id,digest,manifest,byte_count,created_at`,
        [id,principal.tenant_id,projectId,input.digest,JSON.stringify(input.manifest),stored.location,stored.ciphertextSha256,plaintext.length,principal.created_by],
      );
      await client.query(
        `INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload)
         VALUES($1,$2,$3,'snapshot',$4,'snapshot.uploaded',$5::jsonb)`,
        [randomUUID(),principal.tenant_id,principal.created_by,id,JSON.stringify({projectId,digest:input.digest,files:input.manifest.files.length})],
      );
      await client.query(
        `INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,$2,'snapshot',$3,'snapshot.uploaded',$4::jsonb)`,
        [randomUUID(),principal.tenant_id,id,JSON.stringify({projectId,digest:input.digest})],
      );
      await client.query('COMMIT');
      return reply.code(201).send({ snapshot: inserted.rows[0], duplicate: false });
    } catch (error) {
      await client.query('ROLLBACK');
      await storage.remove(id,stored.location).catch(()=>undefined);
      if ((error as { code?: string }).code === '23505') throw new ApiError(409,'snapshot_conflict','The snapshot already exists.');
      throw error;
    } finally { client.release(); }
  });

  app.get('/v1/projects/:projectId/snapshots', async (request) => {
    const { projectId }=projectParams.parse(request.params);
    await authenticateProjectSync(request,pool,projectId);
    const result=await pool.query(
      `SELECT id,project_id,digest,manifest,byte_count,created_at FROM agentseal.snapshots
        WHERE project_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[projectId]);
    return {snapshots:result.rows};
  });

  app.get('/v1/projects/:projectId/snapshots/:snapshotId', async (request) => {
    if (!storage) throw new ApiError(503, 'snapshot_storage_unavailable', 'Encrypted snapshot storage is not configured.');
    const {projectId,snapshotId}=snapshotParams.parse(request.params);
    await authenticateProjectSync(request,pool,projectId);
    const result=await pool.query(
      `SELECT id,digest,manifest,encrypted_path,ciphertext_sha256 FROM agentseal.snapshots WHERE id=$1 AND project_id=$2`,[snapshotId,projectId]);
    if(result.rowCount!==1) throw notFound();
    const row=result.rows[0] as {id:string;digest:string;manifest:unknown;encrypted_path:string;ciphertext_sha256:string};
    const stored=await storage.read(row.id,row.encrypted_path);
    if(stored.ciphertextSha256!==row.ciphertext_sha256) throw new ApiError(500,'snapshot_integrity_failure','The stored snapshot failed integrity verification.');
    const snapshot=JSON.parse(stored.plaintext.toString('utf8')) as z.infer<typeof snapshotSchema>;
    if(snapshot.digest!==row.digest || sha256(canonicalJson(snapshot.manifest))!==row.digest || canonicalJson(snapshot.manifest)!==canonicalJson(row.manifest)) {
      throw new ApiError(500,'snapshot_integrity_failure','The stored snapshot failed integrity verification.');
    }
    return {snapshot:{id:row.id,digest:row.digest,manifest:row.manifest,files:snapshot.files}};
  });
}
