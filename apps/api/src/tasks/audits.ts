import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';
import type { SnapshotStorage } from '../projects/snapshot-storage.js';
import type { RunnerPatchChange } from './patch.js';
import type { ReadOnlyObserverAdapter } from './observer-adapter.js';

const uuid = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const reportSchema = z.object({
  tenantId: uuid,
  patchDigest: digest,
  evidenceSessionId: uuid,
  policyVersion: z.string().min(1).max(128),
  score: z.number().int().min(0).max(100),
  mandatoryChecks: z.array(z.object({ id: z.string().min(1).max(128), state: z.enum(['PASS','FAIL','UNKNOWN']), evidenceIds: z.array(z.string().max(256)).max(100) }).strict()).max(200),
  findings: z.array(z.object({ id: z.string().min(1).max(128), severity: z.enum(['INFO','LOW','MEDIUM','HIGH','CRITICAL']), title: z.string().min(1).max(512), evidenceIds: z.array(z.string().max(256)).max(100) }).strict()).max(1000),
  summary: z.string().max(10000),
}).strict();
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
function requireInternal(request: { headers: Record<string, unknown> }, token?: string): void {
  const authorization = request.headers.authorization;
  if (!token || authorization !== `Bearer ${token}`) throw new ApiError(401, 'unauthorized', 'A trusted audit service token is required.');
}
export function registerAuditRoutes(app: FastifyInstance, pool: Pool, token?: string, observer?: ReadOnlyObserverAdapter, snapshotStorage?: SnapshotStorage): void {
  app.get('/v1/audits', async (request) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'reviewer' || role === 'auditor')) throw new ApiError(403, 'review_role_required', 'Only reviewers, auditors, and owners can view audit reports.');
    const result = await pool.query(`SELECT a.id AS "reportId",a.task_id AS "taskId",p.id AS "projectId",p.name AS "projectName",
      t.state AS "taskState",a.report_digest AS "reportDigest",a.patch_digest AS "patchDigest",a.policy_version AS "policyVersion",
      a.score,a.evidence_complete AS "evidenceComplete",a.commitment_state AS "commitmentState",a.mandatory_checks AS "mandatoryChecks",
      a.findings,a.report->>'summary' AS summary,a.status,a.created_at AS "createdAt"
      FROM agentseal.audit_reports a JOIN agentseal.tasks t ON t.id=a.task_id AND t.tenant_id=a.tenant_id
      JOIN agentseal.projects p ON p.id=t.project_id AND p.tenant_id=t.tenant_id
      WHERE a.tenant_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT 100`, [principal.tenantId]);
    return { audits: result.rows };
  });

  app.post('/v1/internal/tasks/:taskId/audits', async (request, reply) => {
    requireInternal(request, token);
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    const input = reportSchema.parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const run = await client.query(`SELECT t.tenant_id,t.state,t.prompt,r.result FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id AND r.tenant_id=t.tenant_id WHERE t.id=$1 AND t.tenant_id=$2 FOR UPDATE OF t`, [taskId,input.tenantId]);
      if (!run.rowCount) throw notFound();
      const taskRow = run.rows[0] as { tenant_id: string; state: string; prompt?: string; result: Record<string, unknown> | null };
      if (!['FROZEN','REVIEW_REQUIRED'].includes(taskRow.state)) throw new ApiError(409,'task_not_frozen','Only a frozen task can be audited.');
      const result = taskRow.result as { artifactDigest?: string; patchArtifact?: { id?: string; location?: string; ciphertextSha256?: string }; verification?: { command?: string; exitCode?: number; output?: string } } | null;
      if (!result || result.artifactDigest !== input.patchDigest) throw new ApiError(409,'patch_digest_mismatch','The audit report does not match the frozen task artifact.');
      const evidence = await client.query(`SELECT s.status,s.coverage_complete,s.dropped_event_count,
      (SELECT count(*) FROM agentseal.evidence_batches b WHERE b.tenant_id=s.tenant_id AND b.session_id=s.id) AS batch_count,
      (SELECT count(*) FROM agentseal.evidence_batches b WHERE b.tenant_id=s.tenant_id AND b.session_id=s.id AND COALESCE((SELECT c.verification_state FROM agentseal.evidence_commitments c WHERE c.tenant_id=b.tenant_id AND c.session_id=b.session_id AND c.batch_id=b.batch_id ORDER BY c.created_at DESC,c.id DESC LIMIT 1),'MISSING') <> 'VERIFIED') AS unverified_count
      FROM agentseal.evidence_sessions s WHERE s.id=$1 AND s.tenant_id=$2 AND s.task_id=$3`, [input.evidenceSessionId,input.tenantId,taskId]);
      if (!evidence.rowCount) throw new ApiError(409,'evidence_missing','The report must reference retained evidence for this task.');
      const evidenceRow = evidence.rows[0] as { status: string; coverage_complete: boolean; dropped_event_count: number; batch_count: string; unverified_count: string };
      const evidenceComplete = evidenceRow.status === 'SEALED' && evidenceRow.coverage_complete && Number(evidenceRow.dropped_event_count) === 0 && Number(evidenceRow.batch_count) > 0;
      const commitmentState = Number(evidenceRow.batch_count) > 0 && Number(evidenceRow.unverified_count) === 0 ? 'VERIFIED' : 'PENDING';
      let observerFindings = input.findings;
      let mandatoryChecks = input.mandatoryChecks.filter((check) => check.id !== 'observer-model');
      if (!observer) {
        mandatoryChecks = [...mandatoryChecks, { id: 'observer-model', state: 'UNKNOWN' as const, evidenceIds: [] }];
      } else {
        try {
          const evidenceIds = [...new Set(input.mandatoryChecks.flatMap((check) => check.evidenceIds).concat(input.findings.flatMap((finding) => finding.evidenceIds)))];
          let frozenDiff: Array<{ path: string; action: 'WRITE' | 'DELETE'; previousSha256: string | null; nextSha256: string | null; preview: string }> | undefined;
          if (snapshotStorage && result.patchArtifact?.id && result.patchArtifact.location && result.patchArtifact.ciphertextSha256) {
            const storedPatch = await snapshotStorage.read(result.patchArtifact.id, result.patchArtifact.location);
            if (storedPatch.ciphertextSha256 !== result.patchArtifact.ciphertextSha256) {
              throw new Error('Encrypted runner patch artifact integrity check failed.');
            }
            const changes = JSON.parse(storedPatch.plaintext.toString('utf8')) as RunnerPatchChange[];
            let remainingChars = 64_000;
            frozenDiff = changes.slice(0, 50).map((change) => {
              if (!change.contentBase64) return { path: change.path, action: 'DELETE', previousSha256: change.currentDigest ?? null, nextSha256: null, preview: '[DELETED]' };
              const bytes = Buffer.from(change.contentBase64, 'base64');
              const slice = bytes.toString('utf8').slice(0, Math.max(0, Math.min(8_000, remainingChars)));
              remainingChars = Math.max(0, remainingChars - slice.length);
              return { path: change.path, action: 'WRITE', previousSha256: change.currentDigest ?? null, nextSha256: createHash('sha256').update(bytes).digest('hex'), preview: slice };
            });
          }
          const verification = result.verification
            ? { command: result.verification.command ?? '', exitCode: result.verification.exitCode ?? 1, output: String(result.verification.output ?? '').slice(-16_000) }
            : undefined;
          const observerPayload = {
            summary: input.summary,
            mandatoryChecks: input.mandatoryChecks,
            findings: input.findings,
            ...(taskRow.prompt ? { taskPrompt: String(taskRow.prompt).slice(0, 4_000) } : {}),
            ...(verification ? { independentVerification: verification } : {}),
            ...(frozenDiff?.length ? { frozenDiff } : {}),
          };
          const assessment = await observer.review({
            patchDigest: input.patchDigest,
            evidenceIds,
            untrustedContent: JSON.stringify(observerPayload).slice(0, 120_000),
          });
          observerFindings = [...observerFindings, ...assessment.findings.map((finding, index) => ({ ...finding, id: `observer-${index + 1}` }))];
          mandatoryChecks = [...mandatoryChecks, { id: 'observer-model', state: 'PASS' as const, evidenceIds }];
        } catch {
          mandatoryChecks = [...mandatoryChecks, { id: 'observer-model', state: 'UNKNOWN' as const, evidenceIds: [] }];
        }
      }
      const blocked = !evidenceComplete || commitmentState !== 'VERIFIED' || mandatoryChecks.some((check) => check.state !== 'PASS') || observerFindings.some((finding) => finding.severity === 'CRITICAL');
      const status = blocked ? 'BLOCKED' : 'READY';
      const report = { ...input, mandatoryChecks, findings: observerFindings, evidenceComplete, commitmentState, status };
      const reportDigest = createHash('sha256').update(`agentseal:audit-report:v1\0${canonical(report)}`).digest('hex');
      const inserted = await client.query(`INSERT INTO agentseal.audit_reports(id,tenant_id,task_id,patch_digest,report_digest,policy_version,score,evidence_complete,commitment_state,mandatory_checks,findings,report,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13)
      ON CONFLICT(tenant_id,task_id,report_digest) DO NOTHING RETURNING id,report_digest,status,created_at`,
      [randomUUID(),input.tenantId,taskId,input.patchDigest,reportDigest,input.policyVersion,input.score,evidenceComplete,commitmentState,JSON.stringify(mandatoryChecks),JSON.stringify(observerFindings),JSON.stringify(report),status]);
      const stored = inserted.rows[0] ?? (await client.query('SELECT id,report_digest,status,created_at FROM agentseal.audit_reports WHERE tenant_id=$1 AND task_id=$2 AND report_digest=$3',[input.tenantId,taskId,reportDigest])).rows[0];
      if (taskRow.state === 'FROZEN') {
        const transitioned = await client.query(
          `UPDATE agentseal.tasks SET state='REVIEW_REQUIRED', version=version+1, updated_at=now()
             WHERE id=$1 AND tenant_id=$2 AND state='FROZEN' RETURNING version`,
          [taskId, input.tenantId],
        );
        if (transitioned.rowCount) {
          const decision = JSON.stringify({ from: 'FROZEN', to: 'REVIEW_REQUIRED', reportDigest, version: transitioned.rows[0].version });
          await client.query(`INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,NULL,'task',$3,'task.state_changed',$4::jsonb)`, [randomUUID(), input.tenantId, taskId, decision]);
          await client.query(`INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.state_changed',$4::jsonb)`, [randomUUID(), input.tenantId, taskId, decision]);
        }
      }
      await client.query('COMMIT');
      return reply.code(inserted.rowCount ? 201 : 200).send({ audit: stored });
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  });

  app.get('/v1/tasks/:taskId/audit', async (request) => {
    const principal = await authenticate(request,pool);
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    const result = await pool.query(`SELECT report_digest AS "reportDigest",patch_digest AS "patchDigest",policy_version AS "policyVersion",score,evidence_complete AS "evidenceComplete",commitment_state AS "commitmentState",mandatory_checks AS "mandatoryChecks",findings,status,created_at AS "createdAt" FROM agentseal.audit_reports WHERE task_id=$1 AND tenant_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1`, [taskId,principal.tenantId]);
    if (!result.rowCount) throw notFound();
    return { audit: result.rows[0] };
  });
}
