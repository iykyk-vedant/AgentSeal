import { createHash, createPublicKey, timingSafeEqual } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { verifySignedBatch, type EncryptedEvidenceVault, type HcsCommitmentAdapter, type HcsConsensusReceipt, type SignedEvidenceBatch } from '@agentseal/recorder';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';

const uuid = z.string().uuid();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const kind = z.enum(['process.exec','file.write','file.delete','file.rename','network.connect','test.result','heartbeat']);
const eventSchema = z.object({
  schema: z.literal('agentseal.recorder.event.v1'), tenantId: uuid, sessionId: uuid,
  sequence: z.number().int().positive(), observedAt: z.string().datetime(), kind, pid: z.number().int().nonnegative(), cgroup: z.string().min(1).max(512),
  executable: z.string().max(1024).optional(), argvDigest: sha256.optional(), path: z.string().max(4096).optional(), pathDigest: sha256.optional(),
  contentDigest: sha256.optional(), destinationDigest: sha256.optional(), protocol: z.string().max(64).optional(), result: z.string().max(32).optional(),
  previousDigest: sha256, digest: sha256, signature: z.string().min(80).max(256),
}).strict();
const batchSchema = z.object({
  schema: z.literal('agentseal.recorder.batch.v1'), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), tenantId: uuid, sessionId: uuid,
  firstSequence: z.number().int().positive(), lastSequence: z.number().int().positive(), count: z.number().int().positive().max(1000),
  merkleRoot: sha256, previousBatchDigest: sha256, previousEventDigest: sha256, events: z.array(eventSchema).min(1).max(1000), digest: sha256, signature: z.string().min(80).max(256),
  rawEvidenceDigest: sha256.optional(),
}).strict();
const batchSubmissionSchema = z.union([batchSchema, z.object({ batch: batchSchema, rawEvidence: z.string().max(10 * 1024 * 1024) }).strict()]);
const receiptSchema = z.object({ topicId: z.string().regex(/^0\.0\.[1-9]\d{0,9}$/), sequenceNumber: z.number().int().positive(), consensusTimestamp: z.string().min(1).max(64), message: z.string().max(1024), transactionId: z.string().min(1).max(128) }).strict();

function safeExecutableName(value?: string): string | undefined {
  if (!value) return undefined;
  const name = basename(value.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 128);
  return name || undefined;
}

function describeEvent(event: SignedEvidenceBatch['events'][number]) {
  const executable = safeExecutableName(event.executable);
  const targetFingerprint = event.pathDigest;
  const destinationFingerprint = event.destinationDigest;
  const action = event.kind === 'process.exec' ? `Executed ${executable ?? 'a process'}`
    : event.kind === 'file.write' ? 'Opened a file for writing'
      : event.kind === 'file.delete' ? 'Deleted a file'
        : event.kind === 'file.rename' ? 'Renamed a file'
          : event.kind === 'network.connect' ? 'Attempted a network connection'
            : event.kind === 'test.result' ? 'Recorded a test result'
              : 'Recorder heartbeat';
  return {
    action,
    processId: event.pid,
    ...(executable ? { executable } : {}),
    ...(event.result ? { outcome: event.result } : {}),
    ...(targetFingerprint ? { targetFingerprint } : {}),
    ...(destinationFingerprint ? { destinationFingerprint } : {}),
    ...(event.contentDigest ? { contentFingerprint: event.contentDigest } : {}),
    ...(event.protocol ? { protocol: event.protocol } : {}),
  };
}

function internalAuthorized(request: FastifyRequest, configuredToken?: string): boolean {
  if (!configuredToken) throw new ApiError(503, 'recorder_ingest_unconfigured', 'Trusted recorder ingestion is not configured.');
  const authorization = request.headers.authorization;
  const candidate = authorization && /^Bearer ([A-Za-z0-9._~-]{32,512})$/.exec(authorization)?.[1];
  if (!candidate) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(candidate), digest(configuredToken));
}

function requireInternal(request: FastifyRequest, configuredToken?: string): void {
  if (!internalAuthorized(request, configuredToken)) throw new ApiError(401, 'recorder_unauthorized', 'Trusted recorder authentication is required.');
}

export function registerEvidenceRoutes(app: FastifyInstance, pool: Pool, options: { ingestToken?: string; evidenceVault?: EncryptedEvidenceVault; hcsAdapter?: HcsCommitmentAdapter; hcsTopicId?: string } = {}): void {
  app.get('/v1/evidence', async (request) => {
    const principal = await authenticate(request, pool);
    const result = await pool.query(`SELECT s.id AS "sessionId",s.task_id AS "taskId",s.status,s.coverage_complete AS "coverageComplete",
        s.dropped_event_count AS "droppedEvents",s.last_sequence AS "lastSequence",s.last_heartbeat_at AS "lastHeartbeatAt",s.created_at AS "createdAt",
        b.batch_id AS "latestBatchId",b.merkle_root AS "latestBatchRoot",c.verification_state AS "commitmentState",c.topic_id AS "topicId",c.topic_sequence AS "topicSequence",c.consensus_timestamp AS "consensusTimestamp"
      FROM agentseal.evidence_sessions s
      LEFT JOIN LATERAL (SELECT * FROM agentseal.evidence_batches WHERE tenant_id=s.tenant_id AND session_id=s.id ORDER BY last_sequence DESC LIMIT 1) b ON true
      LEFT JOIN LATERAL (SELECT * FROM agentseal.evidence_commitments WHERE tenant_id=s.tenant_id AND session_id=s.id AND batch_id=b.batch_id ORDER BY created_at DESC,id DESC LIMIT 1) c ON true
      WHERE s.tenant_id=$1 ORDER BY s.created_at DESC,s.id DESC LIMIT 100`, [principal.tenantId]);
    return { sessions: result.rows };
  });

  app.get('/v1/evidence/:sessionId/events', async (request) => {
    const principal = await authenticate(request, pool);
    const params = z.object({ sessionId: uuid }).parse(request.params);
    const query = z.object({ afterSequence: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(request.query);
    const session = await pool.query('SELECT public_key_pem AS "publicKeyPem" FROM agentseal.evidence_sessions WHERE id=$1 AND tenant_id=$2', [params.sessionId, principal.tenantId]);
    if (!session.rowCount) throw notFound();
    const events = await pool.query(`SELECT e.sequence,e.observed_at AS "observedAt",e.kind,e.digest,e.previous_digest AS "previousDigest",b.batch_id AS "batchId"
      FROM agentseal.evidence_events e LEFT JOIN agentseal.evidence_batches b ON b.session_id=e.session_id AND b.tenant_id=e.tenant_id
        AND e.sequence BETWEEN b.first_sequence AND b.last_sequence
      WHERE e.session_id=$1 AND e.tenant_id=$2 AND e.sequence>$3 ORDER BY e.sequence LIMIT $4`, [params.sessionId, principal.tenantId, query.afterSequence, query.limit]);
    const batchEvents = new Map<string, Map<number, SignedEvidenceBatch['events'][number]>>();
    if (options.evidenceVault) {
      const key = createPublicKey(session.rows[0]!.publicKeyPem);
      for (const batchId of new Set(events.rows.map((event: { batchId?: string }) => event.batchId).filter((id: string | undefined): id is string => Boolean(id)))) {
        try {
          const batch = await options.evidenceVault.read(principal.tenantId, batchId);
          if (batch.sessionId !== params.sessionId || !verifySignedBatch(batch, key)) continue;
          batchEvents.set(batchId, new Map(batch.events.map((event) => [event.sequence, event])));
        } catch { /* Missing or invalid encrypted evidence is shown without unverifiable details. */ }
      }
    }
    const rows = events.rows.map((row: { batchId?: string; sequence: number; observedAt: Date | string; kind: string; digest: string; previousDigest: string }) => {
      const signedEvent = row.batchId ? batchEvents.get(row.batchId)?.get(Number(row.sequence)) : undefined;
      const observedAtMatches = signedEvent && Date.parse(signedEvent.observedAt) === new Date(row.observedAt).getTime();
      const verified = signedEvent && signedEvent.tenantId === principal.tenantId && signedEvent.sessionId === params.sessionId
        && signedEvent.digest === row.digest && signedEvent.sequence === Number(row.sequence) && signedEvent.kind === row.kind
        && signedEvent.previousDigest === row.previousDigest && observedAtMatches;
      return { ...row, observedAt: verified ? signedEvent.observedAt : row.observedAt, batchId: undefined, ...(verified ? { detailStatus: 'verified', ...describeEvent(signedEvent) } : { detailStatus: 'unavailable' }) };
    });
    return { sessionId: params.sessionId, events: rows, cursor: rows.length ? Number(rows.at(-1)!.sequence) : query.afterSequence };
  });

  app.post('/v1/internal/evidence/sessions', async (request, reply) => {
    requireInternal(request, options.ingestToken);
    const input = z.object({ id: uuid, tenantId: uuid, taskId: uuid, publicKeyPem: z.string().startsWith('-----BEGIN PUBLIC KEY-----').max(4096) }).strict().parse(request.body);
    const task = await pool.query("SELECT id FROM agentseal.tasks WHERE id=$1 AND tenant_id=$2 AND state='RUNNING'", [input.taskId, input.tenantId]);
    if (!task.rowCount) throw new ApiError(409, 'task_not_running', 'A recorder session can only be attached to an active task.');
    const inserted = await pool.query(`INSERT INTO agentseal.evidence_sessions(id,tenant_id,task_id,public_key_pem)
      VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING RETURNING id`, [input.id,input.tenantId,input.taskId,input.publicKeyPem]);
    if (!inserted.rowCount) {
      const existing = await pool.query('SELECT tenant_id,task_id,public_key_pem FROM agentseal.evidence_sessions WHERE id=$1', [input.id]);
      const row = existing.rows[0];
      if (row?.tenant_id !== input.tenantId || row?.task_id !== input.taskId || row?.public_key_pem !== input.publicKeyPem) throw new ApiError(409, 'recorder_session_conflict', 'Recorder session identifier is already bound.');
    }
    return reply.code(inserted.rowCount ? 201 : 200).send({ sessionId: input.id, status: 'COLLECTING' });
  });

  app.post('/v1/internal/evidence/sessions/:sessionId/batches', async (request, reply) => {
    requireInternal(request, options.ingestToken);
    if (!options.evidenceVault) throw new ApiError(503, 'evidence_retention_unconfigured', 'Encrypted recorder evidence retention is not configured.');
    const { sessionId } = z.object({ sessionId: uuid }).parse(request.params);
    const submission = batchSubmissionSchema.parse(request.body);
    const batch = ('batch' in submission ? submission.batch : submission) as SignedEvidenceBatch;
    const rawEvidence = 'batch' in submission ? submission.rawEvidence : undefined;
    if (Boolean(batch.rawEvidenceDigest) !== Boolean(rawEvidence)) throw new ApiError(400, 'raw_evidence_binding_invalid', 'The signed batch and raw audit evidence must be submitted together.');
    if (rawEvidence && createHash('sha256').update(rawEvidence).digest('hex') !== batch.rawEvidenceDigest) throw new ApiError(400, 'raw_evidence_digest_mismatch', 'The raw audit evidence does not match the signed batch digest.');
    if (batch.sessionId !== sessionId) throw new ApiError(400, 'evidence_session_mismatch', 'The evidence batch does not match its session route.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query('SELECT * FROM agentseal.evidence_sessions WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [sessionId,batch.tenantId]);
      if (!found.rowCount) throw notFound();
      const session = found.rows[0] as { public_key_pem: string; last_sequence: string; last_batch_digest: string; status: string };
      const key = createPublicKey(session.public_key_pem);
      if (!verifySignedBatch(batch,key)) throw new ApiError(400, 'evidence_signature_invalid', 'The signed evidence batch failed verification.');
      await options.evidenceVault.append(batch.tenantId, batch);
      if (rawEvidence && batch.rawEvidenceDigest) await options.evidenceVault.appendRawEvidence(batch.tenantId, batch.sessionId, batch.id, batch.rawEvidenceDigest, rawEvidence);
      const duplicate = await client.query('SELECT batch_digest FROM agentseal.evidence_batches WHERE tenant_id=$1 AND session_id=$2 AND batch_id=$3', [batch.tenantId,sessionId,batch.id]);
      if (duplicate.rowCount) {
        if (duplicate.rows[0].batch_digest !== batch.digest) throw new ApiError(409, 'evidence_batch_conflict', 'A different batch already uses this identifier.');
        await client.query('COMMIT');
        return reply.code(200).send({ batchId: batch.id, duplicate: true });
      }
      const expectedSequence = Number(session.last_sequence) + 1;
      let expectedPreviousEventDigest = '0'.repeat(64);
      if (Number(session.last_sequence) > 0) {
        const previous = await client.query('SELECT digest FROM agentseal.evidence_events WHERE session_id=$1 AND tenant_id=$2 AND sequence=$3', [sessionId,batch.tenantId,Number(session.last_sequence)]);
        expectedPreviousEventDigest = previous.rows[0]?.digest ?? '';
      }
      if (session.status !== 'COLLECTING' || batch.firstSequence !== expectedSequence || batch.previousBatchDigest !== session.last_batch_digest || batch.previousEventDigest !== expectedPreviousEventDigest) {
        await client.query("UPDATE agentseal.evidence_sessions SET status='INCOMPLETE',coverage_complete=false,dropped_event_count=dropped_event_count+1 WHERE id=$1 AND tenant_id=$2", [sessionId,batch.tenantId]);
        await client.query('COMMIT');
        throw new ApiError(409, 'evidence_gap', 'The recorder sequence or batch chain is incomplete; execution evidence cannot be released.');
      }
      await client.query(`INSERT INTO agentseal.evidence_batches(tenant_id,session_id,batch_id,first_sequence,last_sequence,event_count,merkle_root,batch_digest,previous_batch_digest)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [batch.tenantId,sessionId,batch.id,batch.firstSequence,batch.lastSequence,batch.count,batch.merkleRoot,batch.digest,batch.previousBatchDigest]);
      for (const event of batch.events) {
        await client.query(`INSERT INTO agentseal.evidence_events(tenant_id,session_id,sequence,observed_at,kind,digest,previous_digest)
          VALUES($1,$2,$3,$4,$5,$6,$7)`, [batch.tenantId,sessionId,event.sequence,event.observedAt,event.kind,event.digest,event.previousDigest]);
      }
      await client.query(`INSERT INTO agentseal.evidence_commitments(id,tenant_id,session_id,batch_id,verification_state)
        VALUES(gen_random_uuid(),$1,$2,$3,'PENDING')`, [batch.tenantId,sessionId,batch.id]);
      const lastHeartbeat = batch.events.filter((event) => event.kind === 'heartbeat').at(-1)?.observedAt ?? null;
      await client.query(`UPDATE agentseal.evidence_sessions SET last_sequence=$3,last_batch_digest=$4,last_heartbeat_at=COALESCE($5,last_heartbeat_at)
        WHERE id=$1 AND tenant_id=$2`, [sessionId,batch.tenantId,batch.lastSequence,batch.digest,lastHeartbeat]);
      await client.query('COMMIT');
      return reply.code(201).send({ batchId: batch.id, lastSequence: batch.lastSequence, duplicate: false });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  });

  app.post('/v1/internal/evidence/sessions/:sessionId/close', async (request, reply) => {
    requireInternal(request, options.ingestToken);
    const { sessionId } = z.object({ sessionId: uuid }).parse(request.params);
    const input = z.object({ coverageComplete: z.boolean(), droppedEvents: z.number().int().min(0).max(1_000_000) }).strict().parse(request.body);
    const result = await pool.query(`UPDATE agentseal.evidence_sessions SET status=$2,coverage_complete=$3,dropped_event_count=dropped_event_count+$4
      WHERE id=$1 AND status='COLLECTING' RETURNING status,coverage_complete,dropped_event_count`,
      [sessionId, input.coverageComplete && input.droppedEvents === 0 ? 'SEALED' : 'INCOMPLETE', input.coverageComplete && input.droppedEvents === 0, input.droppedEvents]);
    if (!result.rowCount) throw notFound();
    return reply.code(200).send({ sessionId, ...result.rows[0] });
  });

  app.post('/v1/internal/evidence/sessions/:sessionId/batches/:batchId/commitment', async (request, reply) => {
    requireInternal(request, options.ingestToken);
    if (!options.hcsAdapter || !options.hcsTopicId) throw new ApiError(503, 'hcs_unconfigured', 'HCS receipt verification is not configured.');
    const params = z.object({ sessionId: uuid, batchId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(request.params);
    const receipt = receiptSchema.parse(request.body) as HcsConsensusReceipt;
    const batch = await pool.query(`SELECT b.*,s.tenant_id FROM agentseal.evidence_batches b JOIN agentseal.evidence_sessions s ON s.id=b.session_id AND s.tenant_id=b.tenant_id
      WHERE b.session_id=$1 AND b.batch_id=$2`, [params.sessionId,params.batchId]);
    if (!batch.rowCount) throw notFound();
    const row = batch.rows[0] as { tenant_id: string; session_id: string; first_sequence: number; last_sequence: number; event_count: number; merkle_root: string; previous_batch_digest: string };
    const message = JSON.stringify({ sessionCommitment: createHash('sha256').update(`agentseal:session:v1\0${params.sessionId}`).digest('hex'), firstSequence: row.first_sequence, lastSequence: row.last_sequence, count: row.event_count, batchRoot: row.merkle_root, previousBatchDigest: row.previous_batch_digest });
    const valid = receipt.topicId === options.hcsTopicId && receipt.message === message && await options.hcsAdapter.verifyReceipt(receipt, { topicId: options.hcsTopicId, message });
    await pool.query(`INSERT INTO agentseal.evidence_commitments(id,tenant_id,session_id,batch_id,verification_state,topic_id,topic_sequence,consensus_timestamp,transaction_id,verified_at)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $4='VERIFIED' THEN now() ELSE NULL END)`,
      [row.tenant_id,params.sessionId,params.batchId,valid ? 'VERIFIED' : 'MISMATCH',receipt.topicId,receipt.sequenceNumber,receipt.consensusTimestamp,receipt.transactionId]);
    if (!valid) throw new ApiError(409, 'hcs_commitment_mismatch', 'The receipt does not verify the exact expected HCS commitment.');
    return reply.code(201).send({ batchId: params.batchId, verificationState: 'VERIFIED', topicId: receipt.topicId, sequenceNumber: receipt.sequenceNumber, consensusTimestamp: receipt.consensusTimestamp });
  });

  app.post('/v1/internal/evidence/sessions/:sessionId/batches/:batchId/commitment/submit', async (request, reply) => {
    requireInternal(request, options.ingestToken);
    if (!options.hcsAdapter || !options.hcsTopicId) throw new ApiError(503, 'hcs_unconfigured', 'HCS commitment publishing is not configured.');
    const params = z.object({ sessionId: uuid, batchId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(request.params);
    const client = await pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const batch = await client.query(`SELECT b.*,s.tenant_id FROM agentseal.evidence_batches b JOIN agentseal.evidence_sessions s ON s.id=b.session_id AND s.tenant_id=b.tenant_id
        WHERE b.session_id=$1 AND b.batch_id=$2 FOR UPDATE OF b`, [params.sessionId,params.batchId]);
      if (!batch.rowCount) throw notFound();
      const row = batch.rows[0] as { tenant_id: string; session_id: string; first_sequence: number | string; last_sequence: number | string; event_count: number | string; merkle_root: string; previous_batch_digest: string };
      const existing = await client.query(`SELECT verification_state,topic_id,topic_sequence,consensus_timestamp,transaction_id
        FROM agentseal.evidence_commitments WHERE tenant_id=$1 AND session_id=$2 AND batch_id=$3 ORDER BY created_at DESC,id DESC LIMIT 1`,
        [row.tenant_id,params.sessionId,params.batchId]);
      if (existing.rows[0]?.verification_state === 'VERIFIED') {
        await client.query('COMMIT');
        transactionOpen = false;
        const previous = existing.rows[0];
        return reply.code(200).send({ batchId: params.batchId, verificationState: 'VERIFIED', duplicate: true, topicId: previous.topic_id, sequenceNumber: Number(previous.topic_sequence), consensusTimestamp: previous.consensus_timestamp });
      }
      const message = JSON.stringify({ sessionCommitment: createHash('sha256').update(`agentseal:session:v1\0${params.sessionId}`).digest('hex'), firstSequence: Number(row.first_sequence), lastSequence: Number(row.last_sequence), count: Number(row.event_count), batchRoot: row.merkle_root, previousBatchDigest: row.previous_batch_digest });
      const receipt = await options.hcsAdapter.submit(options.hcsTopicId,message);
      const valid = receipt.topicId === options.hcsTopicId && receipt.message === message && await options.hcsAdapter.verifyReceipt(receipt,{ topicId: options.hcsTopicId, message });
      await client.query(`INSERT INTO agentseal.evidence_commitments(id,tenant_id,session_id,batch_id,verification_state,topic_id,topic_sequence,consensus_timestamp,transaction_id,verified_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $4='VERIFIED' THEN now() ELSE NULL END)`,
        [row.tenant_id,params.sessionId,params.batchId,valid ? 'VERIFIED' : 'MISMATCH',receipt.topicId,receipt.sequenceNumber,receipt.consensusTimestamp,receipt.transactionId]);
      await client.query('COMMIT');
      transactionOpen = false;
      if (!valid) throw new ApiError(409, 'hcs_commitment_mismatch', 'The submitted receipt does not verify the exact HCS commitment.');
      return reply.code(201).send({ batchId: params.batchId, verificationState: 'VERIFIED', duplicate: false, topicId: receipt.topicId, sequenceNumber: receipt.sequenceNumber, consensusTimestamp: receipt.consensusTimestamp });
    } catch (error) {
      if (transactionOpen) await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  });
}
