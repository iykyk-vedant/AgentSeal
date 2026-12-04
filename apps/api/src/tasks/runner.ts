import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';
import { settleTaskReservation } from '@agentseal/billing/service';
import type { SnapshotStorage } from '../projects/snapshot-storage.js';
import type { RunnerPatchChange } from './patch.js';
import { verifyPatchArtifact } from './patch.js';
import type { SignedEvidenceBatch } from '@agentseal/recorder';

export type RunnerSnapshot = { digest: string; manifest: unknown; files: Array<{ path: string; contentBase64: string }> };
export type RunnerResult = { exitCode: number; agent: { name: string; version: string; model: string }; summary: string; output: string; changedFiles: string[]; artifactDigest: string; patchChanges?: RunnerPatchChange[]; verification: { command: string; exitCode: number; output: string } };
export type RecorderLifecycle = {
  registerSession(input: { id: string; tenantId: string; taskId: string; publicKeyPem: string }): Promise<void>;
  ingestBatch(sessionId: string, batch: SignedEvidenceBatch, rawEvidence: string): Promise<void>;
  closeSession(sessionId: string, input: { coverageComplete: boolean; droppedEvents: number }): Promise<void>;
  submitCommitment(sessionId: string, batchId: string): Promise<{ verificationState: string; topicId: string; sequenceNumber: number; consensusTimestamp: string }>;
};
export type TaskRunner = {
  status(): Promise<{ available: boolean; recorderReady: boolean; mode: string; agent: { name: string; version: string }; reason?: string }>;
  run(input: { taskId: string; projectId: string; tenantId: string; prompt: string; promptSha256: string; snapshot: RunnerSnapshot; runtimeLimitMinutes: number; emit(type: string, payload: unknown): Promise<void>; signal: AbortSignal; recorder?: RecorderLifecycle }): Promise<RunnerResult>;
  cancel(taskId: string): Promise<boolean>;
};

const uuid = z.string().uuid();
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export type OnTaskFrozen = (input: { taskId: string; tenantId: string; runId: string; result: RunnerResult }) => Promise<void>;

export function registerRunnerRoutes(app: FastifyInstance, pool: Pool, runner?: TaskRunner, allowUnrecordedExecution = false, snapshotStorage?: SnapshotStorage, recorderLifecycle?: RecorderLifecycle, onFrozen?: OnTaskFrozen): void {
  const activeControllers = new Map<string, AbortController>();
  app.get('/v1/runner/status', async () => runner ? runner.status() : { available: false, recorderReady: false, mode: 'unavailable', agent: { name: 'OpenCode', version: 'unknown' }, reason: 'The cloud supervisor is not configured.' });

  app.post('/v1/tasks/:taskId/run', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot run tasks.');
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    if (!runner) throw new ApiError(503, 'runner_unavailable', 'The cloud supervisor is not configured.');
    const status = await runner.status();
    if (!status.available) throw new ApiError(503, 'runner_unavailable', status.reason ?? 'The cloud supervisor is unavailable.');
    if (!status.recorderReady && !allowUnrecordedExecution) throw new ApiError(503, 'recorder_required', 'Production execution is disabled until the independent recorder is available.');

    const client = await pool.connect();
    let runId = '';
    let snapshot: RunnerSnapshot;
    let task: { id: string; tenant_id: string; project_id: string; prompt: string; prompt_sha256: string; runtime_limit_minutes: number };
    try {
      await client.query('BEGIN');
      const found = await client.query(`SELECT t.id,t.tenant_id,t.project_id,t.created_by,t.prompt,t.prompt_sha256,t.runtime_limit_minutes,t.state,
        s.id AS snapshot_id,s.digest,s.manifest,s.encrypted_path,s.ciphertext_sha256
        FROM agentseal.tasks t JOIN agentseal.projects p ON p.id=t.project_id AND p.tenant_id=t.tenant_id
        JOIN agentseal.snapshots s ON s.project_id=t.project_id AND s.tenant_id=t.tenant_id
        WHERE t.id=$1 AND t.tenant_id=$2 ORDER BY s.created_at DESC LIMIT 1 FOR UPDATE OF t,p`, [taskId, principal.tenantId]);
      if (!found.rowCount) {
        const exists = await client.query('SELECT 1 FROM agentseal.tasks WHERE id=$1 AND tenant_id=$2', [taskId, principal.tenantId]);
        if (!exists.rowCount) throw notFound();
        throw new ApiError(409, 'snapshot_required', 'Upload a project snapshot before running this task.');
      }
      const row = found.rows[0] as Record<string, unknown>;
      task = row as unknown as typeof task;
      const existing = await client.query('SELECT id,status,result FROM agentseal.task_runs WHERE task_id=$1', [taskId]);
      if (existing.rowCount) {
        await client.query('COMMIT');
        return reply.code(200).send({ run: existing.rows[0], duplicate: true });
      }
      if (row.state !== 'QUEUED') throw new ApiError(409, 'task_not_queued', 'Only a queued task can be run.');
      const active = await client.query("SELECT 1 FROM agentseal.task_runs WHERE project_id=$1 AND status IN ('QUEUED','STARTING','RUNNING') LIMIT 1", [row.project_id]);
      if (active.rowCount) throw new ApiError(409, 'project_run_active', 'This project already has an active task.');
      const stored = await snapshotStorage?.read(String(row.snapshot_id), String(row.encrypted_path));
      if (!stored || stored.ciphertextSha256 !== row.ciphertext_sha256) throw new ApiError(503, 'snapshot_storage_unavailable', 'The project snapshot cannot be verified or read.');
      const parsed = JSON.parse(stored.plaintext.toString('utf8')) as RunnerSnapshot;
      if (parsed.digest !== row.digest) throw new ApiError(503, 'snapshot_integrity_failure', 'The project snapshot does not match its stored digest.');
      snapshot = parsed;
      runId = randomUUID();
      await client.query("UPDATE agentseal.tasks SET state='RUNNING',version=version+1,updated_at=now() WHERE id=$1 AND state='QUEUED'", [taskId]);
      await client.query(`INSERT INTO agentseal.task_runs(id,tenant_id,project_id,task_id,snapshot_id,status,prompt,prompt_sha256,runner_name,runner_version,started_at)
        VALUES($1,$2,$3,$4,$5,'RUNNING',$6,$7,$8,$9,now())`, [runId, row.tenant_id, row.project_id, taskId, row.snapshot_id, row.prompt, row.prompt_sha256, status.agent.name, status.agent.version]);
      await client.query("INSERT INTO agentseal.task_run_events(run_id,sequence,event_type,payload) VALUES($1,1,'status',$2::jsonb)", [runId, JSON.stringify({ status: 'RUNNING' })]);
      const startedPayload = JSON.stringify({ from: 'QUEUED', to: 'RUNNING', runId, snapshotDigest: row.digest, promptSha256: row.prompt_sha256 });
      await client.query("INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,$3,'task',$4,'task.state_changed',$5::jsonb)", [randomUUID(), row.tenant_id, principal.userId, taskId, startedPayload]);
      await client.query("INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.state_changed',$4::jsonb)", [randomUUID(), row.tenant_id, taskId, startedPayload]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }

    const abort = new AbortController();
    activeControllers.set(taskId, abort);
    const timeout = setTimeout(() => abort.abort(new Error('Task runtime limit exceeded.')), Math.min(task!.runtime_limit_minutes, 120) * 60_000);
    const emit = async (type: string, payload: unknown) => {
      const safeType = z.enum(['status','agent_output','verification','error']).parse(type);
      await pool.query(`INSERT INTO agentseal.task_run_events(run_id,sequence,event_type,payload)
        SELECT $1,COALESCE(MAX(sequence),0)+1,$2,$3::jsonb FROM agentseal.task_run_events WHERE run_id=$1`, [runId, safeType, JSON.stringify(payload)]);
    };
    void (async () => {
      try {
        const result = await runner!.run({ taskId, projectId: task!.project_id, tenantId: task!.tenant_id, prompt: task!.prompt, promptSha256: task!.prompt_sha256,
          snapshot, runtimeLimitMinutes: task!.runtime_limit_minutes, emit, signal: abort.signal, ...(recorderLifecycle ? { recorder: recorderLifecycle } : {}) });
        if (abort.signal.aborted) throw abort.signal.reason ?? new Error('Task execution was stopped.');
        const storedResult = { ...result } as Record<string, unknown>;
        delete storedResult.patchChanges;
        let artifactStored = false;
        if (result.patchChanges && snapshotStorage) {
          const manifest = snapshot.manifest as { files?: Array<{ path: string; sha256: string }> };
          verifyPatchArtifact({ baseFiles: manifest.files ?? [], changedFiles: result.changedFiles, patchChanges: result.patchChanges, artifactDigest: result.artifactDigest });
          const artifactId = randomUUID();
          const stored = await snapshotStorage.write(artifactId, Buffer.from(JSON.stringify(result.patchChanges)));
          storedResult.patchArtifact = { id: artifactId, location: stored.location, ciphertextSha256: stored.ciphertextSha256 };
          artifactStored = true;
        }
        const valid = result.exitCode === 0 && result.verification.exitCode === 0 && /^[a-f0-9]{64}$/.test(result.artifactDigest) && artifactStored;
        const finalStatus = valid ? 'COMPLETED_UNAUDITED' : 'FAILED';
        const tx = await pool.connect();
        try {
          await tx.query('BEGIN');
          await tx.query("UPDATE agentseal.task_runs SET status=$2,result=$3::jsonb,finished_at=now() WHERE id=$1 AND status IN ('QUEUED','STARTING','RUNNING')", [runId, finalStatus, JSON.stringify(storedResult)]);
          await tx.query('UPDATE agentseal.tasks SET state=$2,version=version+1,updated_at=now() WHERE id=$1 AND state=\'RUNNING\'', [taskId, valid ? 'FROZEN' : 'FAILED']);
          const statePayload = JSON.stringify({ from: 'RUNNING', to: valid ? 'FROZEN' : 'FAILED', runId });
          await tx.query("INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,NULL,'task',$3,'task.state_changed',$4::jsonb)", [randomUUID(), task!.tenant_id, taskId, statePayload]);
          await tx.query("INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.state_changed',$4::jsonb)", [randomUUID(), task!.tenant_id, taskId, statePayload]);
          await tx.query("INSERT INTO agentseal.task_run_events(run_id,sequence,event_type,payload) SELECT $1,COALESCE(MAX(sequence),0)+1,'status',$2::jsonb FROM agentseal.task_run_events WHERE run_id=$1", [runId, JSON.stringify({ status: finalStatus })]);
          await tx.query('COMMIT');
        } catch (error) { await tx.query('ROLLBACK'); throw error; } finally { tx.release(); }
        if (valid && onFrozen) {
          try { await onFrozen({ taskId, tenantId: task!.tenant_id, runId, result }); }
          catch (auditError) {
            await emit('error', { message: auditError instanceof Error ? auditError.message : 'Automated audit could not be completed.' }).catch(() => undefined);
          }
        }
      } catch (error) {
        clearTimeout(timeout);
        const reason = abort.signal.aborted ? 'Task runtime limit exceeded.' : error instanceof Error ? error.message : 'Task runner failed.';
        const metering = await pool.query(`SELECT t.runtime_limit_minutes, GREATEST(0,LEAST(t.runtime_limit_minutes,CEIL(EXTRACT(EPOCH FROM (now()-r.started_at))/60)::int)) AS elapsed_minutes FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id WHERE t.id=$1`, [taskId]);
        const reservation = await pool.query("SELECT status FROM agentseal.credit_reservations WHERE task_id=$1 AND tenant_id=$2", [taskId, task!.tenant_id]);
        if (metering.rowCount && reservation.rows[0]?.status === 'ACTIVE') {
          try { await settleTaskReservation({ tenantId: task!.tenant_id, taskId, actualActiveMinutes: Number(metering.rows[0].elapsed_minutes), auditPerformed: false, executionStarted: true, outcome: abort.signal.aborted ? 'CANCELLED' : 'FAILED' }, pool); }
          catch { /* Keep the task failed; the active reservation remains visible for operator reconciliation. */ }
        }
        const tx = await pool.connect();
        try {
          await tx.query('BEGIN');
          await tx.query("UPDATE agentseal.task_runs SET status=$3,result=$2::jsonb,finished_at=now() WHERE id=$1 AND status IN ('QUEUED','STARTING','RUNNING')", [runId, JSON.stringify({ exitCode: 1, error: reason }), abort.signal.aborted ? 'CANCELLED' : 'FAILED']);
          await tx.query("UPDATE agentseal.tasks SET state=$2,version=version+1,updated_at=now() WHERE id=$1 AND state='RUNNING'", [taskId, abort.signal.aborted ? 'CANCELLED' : 'FAILED']);
          await tx.query("INSERT INTO agentseal.task_run_events(run_id,sequence,event_type,payload) SELECT $1,COALESCE(MAX(sequence),0)+1,$3,$2::jsonb FROM agentseal.task_run_events WHERE run_id=$1", [runId, JSON.stringify({ message: reason }), abort.signal.aborted ? 'status' : 'error']);
          await tx.query('COMMIT');
        } catch { await tx.query('ROLLBACK').catch(() => undefined); } finally { tx.release(); }
      } finally { clearTimeout(timeout); activeControllers.delete(taskId); }
    })();
    return reply.code(202).send({ run: { id: runId, taskId, status: 'RUNNING', promptSha256: task!.prompt_sha256 }, duplicate: false });
  });

  app.post('/v1/tasks/:taskId/cancel', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot cancel tasks.');
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    const result = await pool.query("SELECT id FROM agentseal.task_runs WHERE task_id=$1 AND tenant_id=$2 AND status IN ('QUEUED','STARTING','RUNNING')", [taskId, principal.tenantId]);
    if (!result.rowCount) throw new ApiError(409, 'run_not_active', 'Only an active task run can be cancelled.');
    if (!runner || !(await runner.cancel(taskId))) throw new ApiError(503, 'cancel_unavailable', 'The supervisor could not stop the task process tree.');
    const metering = await pool.query(`SELECT t.runtime_limit_minutes, GREATEST(0,LEAST(t.runtime_limit_minutes,CEIL(EXTRACT(EPOCH FROM (now()-r.started_at))/60)::int)) AS elapsed_minutes FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id WHERE t.id=$1 AND t.tenant_id=$2`, [taskId, principal.tenantId]);
    if (metering.rowCount) await settleTaskReservation({ tenantId: principal.tenantId, taskId, actualActiveMinutes: Number(metering.rows[0].elapsed_minutes), auditPerformed: false, executionStarted: true, outcome: 'CANCELLED' }, pool);
    activeControllers.get(taskId)?.abort(new Error('Task cancelled by an authorized workspace member.'));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE agentseal.task_runs SET status='CANCELLED',finished_at=now() WHERE task_id=$1 AND tenant_id=$2 AND status IN ('QUEUED','STARTING','RUNNING')", [taskId, principal.tenantId]);
      await client.query("UPDATE agentseal.tasks SET state='CANCELLED',version=version+1,updated_at=now() WHERE id=$1 AND tenant_id=$2 AND state='RUNNING'", [taskId, principal.tenantId]);
      const cancelledPayload = JSON.stringify({ from: 'RUNNING', to: 'CANCELLED' });
      await client.query("INSERT INTO agentseal.audit_events(id,tenant_id,actor_user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,$3,'task',$4,'task.state_changed',$5::jsonb)", [randomUUID(), principal.tenantId, principal.userId, taskId, cancelledPayload]);
      await client.query("INSERT INTO agentseal.outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'task',$3,'task.state_changed',$4::jsonb)", [randomUUID(), principal.tenantId, taskId, cancelledPayload]);
      await client.query("INSERT INTO agentseal.task_run_events(run_id,sequence,event_type,payload) SELECT id,COALESCE((SELECT MAX(sequence) FROM agentseal.task_run_events WHERE run_id=agentseal.task_runs.id),0)+1,'status',$2::jsonb FROM agentseal.task_runs WHERE task_id=$1", [taskId, JSON.stringify({ status: 'CANCELLED' })]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    return reply.code(200).send({ status: 'CANCELLED' });
  });

  app.get('/v1/tasks/:taskId/run', async (request) => {
    const principal = await authenticate(request, pool);
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    const result = await pool.query('SELECT id,task_id,status,result,created_at,started_at,finished_at FROM agentseal.task_runs WHERE task_id=$1 AND tenant_id=$2', [taskId, principal.tenantId]);
    if (!result.rowCount) throw notFound();
    return { run: result.rows[0] };
  });

  app.get('/v1/tasks/:taskId/events', async (request, reply) => {
    const principal = await authenticate(request, pool);
    const { taskId } = z.object({ taskId: uuid }).parse(request.params);
    const run = await pool.query('SELECT id FROM agentseal.task_runs WHERE task_id=$1 AND tenant_id=$2', [taskId, principal.tenantId]);
    if (!run.rowCount) throw notFound();
    const cursorRaw = request.headers['last-event-id'] ?? (request.query as { after?: string }).after ?? '0';
    const cursor = Number.parseInt(String(cursorRaw), 10);
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new ApiError(400, 'invalid_event_cursor', 'The event cursor is invalid.');
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type':'text/event-stream; charset=utf-8', 'cache-control':'no-cache, no-transform', connection:'keep-alive', 'x-accel-buffering':'no' });
    let after = cursor;
    let misses = 0;
    while (!reply.raw.destroyed && misses < 120) {
      const events = await pool.query('SELECT sequence,event_type,payload,created_at FROM agentseal.task_run_events WHERE run_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 100', [run.rows[0].id, after]);
      if (events.rowCount) {
        for (const event of events.rows) {
          after = Number(event.sequence);
          reply.raw.write(`id: ${after}\nevent: ${event.event_type}\ndata: ${JSON.stringify(event.payload)}\n\n`);
        }
        misses = 0;
      } else { reply.raw.write(': keep-alive\n\n'); misses += 1; await delay(1000); }
      const terminal = await pool.query("SELECT status FROM agentseal.task_runs WHERE id=$1 AND status IN ('COMPLETED_UNAUDITED','FAILED','CANCELLED')", [run.rows[0].id]);
      if (terminal.rowCount && !events.rowCount) break;
    }
    reply.raw.end();
  });
}
