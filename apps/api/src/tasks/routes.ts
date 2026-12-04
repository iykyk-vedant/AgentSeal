import { createHash, createPublicKey, randomUUID, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';
import type { TaskState } from './service.js';
import { reserveTaskCredits, settleTaskReservation } from '@agentseal/billing/service';
import { createRelease, verifyRelease, type SignedRelease } from '@agentseal/policy';
import type { SnapshotStorage } from '../projects/snapshot-storage.js';

const idSchema = z.string().uuid();
const taskSchema = z.object({
  prompt: z.string().max(10_000).refine((value) => value.trim().length > 0, 'Prompt cannot be blank.'),
}).strict();

function sha256(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function eventId(): string { return randomUUID(); }
function safeTask(row: Record<string, unknown>) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    createdBy: row.created_by,
    prompt: row.prompt,
    promptSha256: row.prompt_sha256,
    state: row.state,
    version: row.version,
    runtimeLimitMinutes: row.runtime_limit_minutes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerTaskRoutes(app: FastifyInstance, pool: Pool, snapshotStorage?: SnapshotStorage, releaseSigningKey?: KeyObject): void {
  app.post('/v1/projects/:projectId/tasks', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot create tasks.');
    const { projectId } = z.object({ projectId: idSchema }).parse(request.params);
    const input = taskSchema.parse(request.body);
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 128) {
      throw new ApiError(400, 'idempotency_key_required', 'A valid Idempotency-Key header is required.');
    }
    const promptSha256 = sha256(input.prompt);
    const requestSha256 = sha256(JSON.stringify([principal.tenantId, projectId, input.prompt]));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const project = await client.query(
        'SELECT id FROM agentseal.projects WHERE id = $1 AND tenant_id = $2 FOR KEY SHARE',
        [projectId, principal.tenantId],
      );
      if (project.rows.length === 0) throw notFound();

      const existing = await client.query(
        `SELECT id, tenant_id, project_id, created_by, prompt, prompt_sha256, state, version, runtime_limit_minutes, created_at, updated_at, request_sha256
           FROM agentseal.tasks WHERE tenant_id = $1 AND created_by = $2 AND idempotency_key = $3 FOR UPDATE`,
        [principal.tenantId, principal.userId, idempotencyKey],
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0] as Record<string, unknown>;
        if (row.request_sha256 !== requestSha256) throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different request.');
        const reservation=await client.query('SELECT id,reserved_cents,status FROM agentseal.credit_reservations WHERE task_id=$1 AND tenant_id=$2',[row.id,principal.tenantId]);
        await client.query('COMMIT');
        return reply.code(200).send({ task: safeTask(row), ...(reservation.rows[0]?{reservation:{id:reservation.rows[0].id,reservedCents:Number(reservation.rows[0].reserved_cents),status:reservation.rows[0].status}}:{}) });
      }

      const awaitingPull = await client.query(`SELECT 1 FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id AND r.tenant_id=t.tenant_id
        WHERE t.project_id=$1 AND t.tenant_id=$2 AND t.state='APPROVED' AND r.result ? 'signedRelease' AND NOT (r.result ? 'pullAcknowledgement') LIMIT 1`, [projectId, principal.tenantId]);
      if (awaitingPull.rowCount) throw new ApiError(409, 'pull_ack_required', 'Apply and acknowledge the approved release before starting another task in this project.');

      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO agentseal.tasks(id, tenant_id, project_id, created_by, idempotency_key, request_sha256, prompt, prompt_sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, tenant_id, project_id, created_by, prompt, prompt_sha256, state, version, runtime_limit_minutes, created_at, updated_at`,
        [id, principal.tenantId, projectId, principal.userId, idempotencyKey, requestSha256, input.prompt, promptSha256],
      );
      const admission=await reserveTaskCredits(client,{tenantId:principal.tenantId,taskId:id});
      await client.query(
        `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
         VALUES ($1, $2, $3, 'task', $4, 'task.created', $5::jsonb)`,
        [eventId(), principal.tenantId, principal.userId, id, JSON.stringify({ prompt_sha256: promptSha256, reservation_id:admission.reservationId, reserved_cents:admission.estimate.reservedCents })],
      );
      await client.query(
        `INSERT INTO agentseal.outbox_events(id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1, $2, 'task', $3, 'task.created', $4::jsonb)`,
        [eventId(), principal.tenantId, id, JSON.stringify({ taskId: id, promptSha256, reservationId:admission.reservationId })],
      );
      await client.query('COMMIT');
      return reply.code(201).send({ task: safeTask(inserted.rows[0] as Record<string, unknown>),reservation:{id:admission.reservationId,reservedCents:admission.estimate.reservedCents,estimate:admission.estimate},wallet:{availableCents:admission.availableCents,reservedCents:admission.reservedCents} });
    } catch (error) {
      await client.query('ROLLBACK');
      const pgError = error as { code?: string };
      if (pgError.code === '23505') {
        const retry = await pool.query(
          `SELECT id, tenant_id, project_id, created_by, prompt, prompt_sha256, state, version, runtime_limit_minutes, created_at, updated_at, request_sha256
             FROM agentseal.tasks WHERE tenant_id = $1 AND created_by = $2 AND idempotency_key = $3`,
          [principal.tenantId, principal.userId, idempotencyKey],
        );
        if (retry.rows.length === 0) throw error;
        const row = retry.rows[0] as Record<string, unknown>;
        if (row.request_sha256 !== requestSha256) throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different request.');
        const reservation=await pool.query('SELECT id,reserved_cents,status FROM agentseal.credit_reservations WHERE task_id=$1 AND tenant_id=$2',[row.id,principal.tenantId]);
        return reply.code(200).send({ task: safeTask(row), ...(reservation.rows[0]?{reservation:{id:reservation.rows[0].id,reservedCents:Number(reservation.rows[0].reserved_cents),status:reservation.rows[0].status}}:{}) });
      }
      throw error;
    } finally {
      client.release();
    }
  });

  app.get('/v1/tasks/:taskId', async (request) => {
    const principal = await authenticate(request, pool);
    const { taskId } = z.object({ taskId: idSchema }).parse(request.params);
    const result = await pool.query(
      `SELECT id, tenant_id, project_id, created_by, prompt, prompt_sha256, state, version, runtime_limit_minutes, created_at, updated_at
         FROM agentseal.tasks WHERE id = $1 AND tenant_id = $2`,
      [taskId, principal.tenantId],
    );
    if (result.rows.length === 0) throw notFound();
    return { task: safeTask(result.rows[0] as Record<string, unknown>) };
  });

  app.post('/v1/tasks/:taskId/approve', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'reviewer' || role === 'owner')) throw new ApiError(403, 'reviewer_required', 'Reviewer membership is required to approve a task.');
    const { taskId } = z.object({ taskId: idSchema }).parse(request.params);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const task = await client.query('SELECT id,state,project_id,version FROM agentseal.tasks WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [taskId,principal.tenantId]);
      if (!task.rowCount) throw notFound();
      if (task.rows[0].state !== 'REVIEW_REQUIRED') throw new ApiError(409, 'invalid_transition', 'Only a task awaiting review can be approved.');
      const approval = z.object({ reportDigest: z.string().regex(/^[a-f0-9]{64}$/), patchDigest: z.string().regex(/^[a-f0-9]{64}$/), acknowledged: z.literal(true) }).strict().parse(request.body);
      const audit = await client.query(`SELECT report_digest,patch_digest,policy_version,status,evidence_complete,commitment_state,mandatory_checks FROM agentseal.audit_reports WHERE task_id=$1 AND tenant_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1 FOR SHARE`, [taskId, principal.tenantId]);
      if (!audit.rowCount) throw new ApiError(409, 'audit_required', 'An evidence-complete audit report is required before approval.');
      const report = audit.rows[0] as { report_digest: string; patch_digest: string; policy_version: string; status: string; evidence_complete: boolean; commitment_state: string; mandatory_checks: Array<{state?: string}> };
      if (report.status !== 'READY' || !report.evidence_complete || report.commitment_state !== 'VERIFIED' || report.mandatory_checks.some((check) => check.state !== 'PASS')) throw new ApiError(409, 'audit_blocked', 'The latest audit has an unresolved mandatory check or evidence commitment.');
      if (report.report_digest !== approval.reportDigest || report.patch_digest !== approval.patchDigest) throw new ApiError(409, 'audit_digest_mismatch', 'Approval must acknowledge the exact latest report and patch digests.');
      if (!releaseSigningKey) throw new ApiError(503, 'release_signing_unavailable', 'Release signing is not configured. The task was not approved.');
      const run = await client.query(`SELECT r.result,s.digest AS base_digest FROM agentseal.task_runs r JOIN agentseal.snapshots s ON s.id=r.snapshot_id AND s.tenant_id=r.tenant_id
        WHERE r.task_id=$1 AND r.tenant_id=$2 FOR UPDATE OF r`, [taskId,principal.tenantId]);
      const runResult = run.rows[0]?.result as { artifactDigest?: string; patchArtifact?: { id?: string; location?: string; ciphertextSha256?: string } } | undefined;
      if (!runResult?.patchArtifact?.id || !runResult.patchArtifact.location || !runResult.patchArtifact.ciphertextSha256 || runResult.artifactDigest !== report.patch_digest) throw new ApiError(409, 'release_artifact_missing', 'The encrypted runner patch artifact is unavailable; approval was not recorded.');
      const signedRelease = createRelease({ tenantId: principal.tenantId, taskId, baseDigest: String(run.rows[0].base_digest), patchDigest: report.patch_digest, reportDigest: report.report_digest, policyVersion: report.policy_version, signingKey: releaseSigningKey });
      if (runResult.artifactDigest !== approval.patchDigest) throw new ApiError(409, 'artifact_digest_mismatch', 'The patch digest no longer matches the frozen task artifact.');
      const updated = await client.query(`UPDATE agentseal.tasks SET state='APPROVED',version=version+1,approved_report_digest=$3,approved_patch_digest=$4,updated_at=now() WHERE id=$1 AND tenant_id=$2 AND state='REVIEW_REQUIRED' RETURNING id,tenant_id,project_id,state,version,updated_at`, [taskId,principal.tenantId,report.report_digest,report.patch_digest]);
      if (!updated.rowCount) throw new ApiError(409, 'state_conflict', 'The task changed before approval was recorded.');
      const row = updated.rows[0] as { id: string; tenant_id: string; project_id: string; state: TaskState; version: number; updated_at: Date };
      const decision = JSON.stringify({ from: 'REVIEW_REQUIRED', to: 'APPROVED', reportDigest: report.report_digest, patchDigest: report.patch_digest, version: row.version });
      await client.query(`INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,$3,'task',$4,'task.approved',$5::jsonb)`, [eventId(),principal.tenantId,principal.userId,taskId,decision]);
      await client.query(`INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.approved',$4::jsonb)`, [eventId(),principal.tenantId,taskId,decision]);
      await client.query(`UPDATE agentseal.task_runs SET result=jsonb_set(result,'{signedRelease}',$3::jsonb,true) WHERE task_id=$1 AND tenant_id=$2`, [taskId,principal.tenantId,JSON.stringify(signedRelease)]);
      await client.query('COMMIT');
      return reply.code(200).send({ task: { id: row.id, tenantId: row.tenant_id, projectId: row.project_id, state: row.state, version: row.version, updatedAt: row.updated_at }, reportDigest: report.report_digest, patchDigest: report.patch_digest });
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  });

  app.post('/v1/tasks/:taskId/reject', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'reviewer' || role === 'owner')) throw new ApiError(403, 'reviewer_required', 'Reviewer membership is required to reject a task.');
    const { taskId } = z.object({ taskId: idSchema }).parse(request.params);
    const bodyInput = request.body && typeof request.body === 'object'
      ? z.object({ reason: z.string().trim().min(1).max(1000).optional() }).strict().parse(request.body)
      : {};
    const client = await pool.connect();
    let row: { id: string; tenant_id: string; project_id: string; state: TaskState; version: number; updated_at: Date } | undefined;
    try {
      await client.query('BEGIN');
      const task = await client.query('SELECT id,state,project_id,version FROM agentseal.tasks WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [taskId, principal.tenantId]);
      if (!task.rowCount) throw notFound();
      const previousState = task.rows[0].state as TaskState;
      if (previousState !== 'REVIEW_REQUIRED' && previousState !== 'FROZEN') {
        throw new ApiError(409, 'invalid_transition', 'Only a frozen or reviewable task can be rejected.');
      }
      const updated = await client.query(
        `UPDATE agentseal.tasks SET state='REJECTED',version=version+1,updated_at=now() WHERE id=$1 AND tenant_id=$2 AND state=$3 RETURNING id,tenant_id,project_id,state,version,updated_at`,
        [taskId, principal.tenantId, previousState],
      );
      if (!updated.rowCount) throw new ApiError(409, 'state_conflict', 'The task changed before rejection was recorded.');
      row = updated.rows[0] as { id: string; tenant_id: string; project_id: string; state: TaskState; version: number; updated_at: Date };
      const decision = JSON.stringify({ from: previousState, to: 'REJECTED', version: row.version, ...(bodyInput.reason ? { reason: bodyInput.reason } : {}) });
      await client.query(`INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,$3,'task',$4,'task.rejected',$5::jsonb)`, [eventId(), principal.tenantId, principal.userId, taskId, decision]);
      await client.query(`INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.rejected',$4::jsonb)`, [eventId(), principal.tenantId, taskId, decision]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }

    const activeReservation = await pool.query(
      `SELECT r.status, t.runtime_limit_minutes, GREATEST(0, LEAST(t.runtime_limit_minutes, CEIL(EXTRACT(EPOCH FROM (now() - COALESCE(tr.started_at, t.created_at))) / 60)::int)) AS elapsed_minutes
         FROM agentseal.credit_reservations r
         JOIN agentseal.tasks t ON t.id=r.task_id AND t.tenant_id=r.tenant_id
         LEFT JOIN agentseal.task_runs tr ON tr.task_id=r.task_id AND tr.tenant_id=r.tenant_id
        WHERE r.task_id=$1 AND r.tenant_id=$2`,
      [taskId, principal.tenantId],
    );
    if (activeReservation.rowCount && activeReservation.rows[0].status === 'ACTIVE') {
      await settleTaskReservation({
        tenantId: principal.tenantId,
        taskId,
        actualActiveMinutes: Number(activeReservation.rows[0].elapsed_minutes ?? 0),
        auditPerformed: false,
        executionStarted: true,
        outcome: 'CANCELLED',
      }, pool);
    }
    return reply.code(200).send({ task: { id: row!.id, tenantId: row!.tenant_id, projectId: row!.project_id, state: row!.state, version: row!.version, updatedAt: row!.updated_at } });
  });

  app.get('/v1/tasks/:taskId/release', async (request) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot pull project releases.');
    const { taskId } = z.object({ taskId: idSchema }).parse(request.params);
    if (!snapshotStorage || !releaseSigningKey) throw new ApiError(503, 'release_unavailable', 'Encrypted release storage or signing is not configured.');
    const result = await pool.query(`SELECT t.state,t.approved_report_digest,t.approved_patch_digest,r.result
      FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id AND r.tenant_id=t.tenant_id WHERE t.id=$1 AND t.tenant_id=$2`, [taskId,principal.tenantId]);
    if (!result.rowCount) throw notFound();
    const row = result.rows[0] as { state: string; approved_report_digest: string | null; approved_patch_digest: string | null; result: Record<string, unknown> | null };
    if (row.state !== 'APPROVED') throw new ApiError(409, 'release_not_approved', 'Only an approved task has a pullable release.');
    const release = row.result?.signedRelease as SignedRelease | undefined;
    const patch = row.result?.patchArtifact as { id?: string; location?: string; ciphertextSha256?: string } | undefined;
    if (!release || !patch?.id || !patch.location || !patch.ciphertextSha256 || release.taskId !== taskId || release.tenantId !== principal.tenantId || release.reportDigest !== row.approved_report_digest || release.patchDigest !== row.approved_patch_digest || !verifyRelease(release, createPublicKey(releaseSigningKey))) throw new ApiError(409, 'release_integrity_failure', 'The approved release signature or digest binding is invalid.');
    const stored = await snapshotStorage.read(patch.id, patch.location);
    if (stored.ciphertextSha256 !== patch.ciphertextSha256) throw new ApiError(409, 'release_integrity_failure', 'Encrypted release artifact integrity check failed.');
    let changes: unknown;
    try { changes = JSON.parse(stored.plaintext.toString('utf8')); } catch { throw new ApiError(409, 'release_integrity_failure', 'Encrypted release artifact data is invalid.'); }
    if (!Array.isArray(changes)) throw new ApiError(409, 'release_integrity_failure', 'Encrypted release artifact schema is invalid.');
    return { release, changes };
  });

  app.post('/v1/tasks/:taskId/pull-ack', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot acknowledge a project pull.');
    const { taskId } = z.object({ taskId: idSchema }).parse(request.params);
    const { releaseDigest } = z.object({ releaseDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(`SELECT t.state,r.result FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id AND r.tenant_id=t.tenant_id WHERE t.id=$1 AND t.tenant_id=$2 FOR UPDATE OF t,r`, [taskId,principal.tenantId]);
      if (!found.rowCount) throw notFound();
      if (found.rows[0].state !== 'APPROVED') throw new ApiError(409, 'release_not_approved', 'Only an approved task release can be acknowledged.');
      const storedResult = found.rows[0].result as Record<string, unknown> | null;
      const release = storedResult?.signedRelease as SignedRelease | undefined;
      if (!release || !releaseSigningKey || release.taskId !== taskId || release.tenantId !== principal.tenantId || !verifyRelease(release, createPublicKey(releaseSigningKey))) throw new ApiError(409, 'release_integrity_failure', 'The approved release signature or scope is invalid.');
      if (release.releaseDigest !== releaseDigest) throw new ApiError(409, 'release_digest_mismatch', 'Acknowledgement must match the exact approved release digest.');
      const previous = storedResult?.pullAcknowledgement as { releaseDigest?: string } | undefined;
      if (previous && previous.releaseDigest !== releaseDigest) throw new ApiError(409, 'pull_already_acknowledged', 'A different release was already acknowledged.');
      if (!previous) {
        const acknowledgement = { releaseDigest, actorUserId: principal.userId, acknowledgedAt: new Date().toISOString() };
        await client.query(`UPDATE agentseal.task_runs SET result=jsonb_set(result,'{pullAcknowledgement}',$3::jsonb,true) WHERE task_id=$1 AND tenant_id=$2`, [taskId,principal.tenantId,JSON.stringify(acknowledgement)]);
        await client.query(`INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,$3,'task',$4,'task.pull_acknowledged',$5::jsonb)`, [eventId(),principal.tenantId,principal.userId,taskId,JSON.stringify(acknowledgement)]);
        await client.query(`INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.pull_acknowledged',$4::jsonb)`, [eventId(),principal.tenantId,taskId,JSON.stringify(acknowledgement)]);
      }
      await client.query('COMMIT');
      return reply.code(previous ? 200 : 201).send({ acknowledged: true, duplicate: Boolean(previous), taskId, releaseDigest });
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  });
}
