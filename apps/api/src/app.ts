import { randomUUID } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import { registerAuthRoutes } from './auth/routes.js';
import { ApiError } from './errors.js';
import { registerProjectRoutes } from './projects/routes.js';
import { registerProjectPairingRoutes } from './projects/pairings.js';
import { registerSnapshotRoutes } from './projects/snapshots.js';
import { registerTaskRoutes } from './tasks/routes.js';
import { registerBillingRoutes, type DepositVerifier } from './billing/routes.js';
import { registerEconomicsRoutes, type EconomicsRoutesOptions } from './billing/economics-routes.js';
import { registerTreasuryRoutes } from './billing/treasury-routes.js';
import { BillingError } from '@agentseal/billing/service';
import type { UniswapTreasuryService } from '@agentseal/billing/uniswap';
import { registerRunnerRoutes, type OnTaskFrozen, type RecorderLifecycle, type TaskRunner } from './tasks/runner.js';
import { registerEvidenceRoutes } from './evidence/routes.js';
import { registerAuditRoutes } from './tasks/audits.js';
import { registerEnsRoutes, type EnsObserverResolver } from './ens/routes.js';
import { evaluateAudit } from '@agentseal/policy';
import { settleTaskReservation } from '@agentseal/billing/service';
import type { HcsCommitmentAdapter } from '@agentseal/recorder';
import type { EncryptedEvidenceVault } from '@agentseal/recorder';
import type { ReadOnlyObserverAdapter } from './tasks/observer-adapter.js';

export function createApp(options: { pool: Pool; snapshotStorage?: import('./projects/snapshot-storage.js').SnapshotStorage; evidenceVault?: EncryptedEvidenceVault; releaseSigningKey?: KeyObject; depositVerifier?: DepositVerifier; taskRunner?: TaskRunner; allowUnrecordedExecution?: boolean; recorderIngestToken?: string; hcsAdapter?: HcsCommitmentAdapter; hcsTopicId?: string; auditIngestToken?: string; auditObserver?: ReadOnlyObserverAdapter; autoAudit?: boolean; ensResolver?: EnsObserverResolver; economics?: EconomicsRoutesOptions; uniswapTreasury?: UniswapTreasuryService }) {
  const app = Fastify({ logger: false, bodyLimit: 15 * 1024 * 1024, genReqId: () => randomUUID() });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, requestId: request.id } });
    }
    if (error instanceof BillingError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, requestId: request.id } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'validation_error', message: 'The request is invalid.', requestId: request.id } });
    }
    if ((error as { statusCode?: number }).statusCode === 413) {
      return reply.code(413).send({ error: { code: 'payload_too_large', message: 'The request exceeds the allowed size.', requestId: request.id } });
    }
    return reply.code(500).send({ error: { code: 'internal_error', message: 'An unexpected error occurred.', requestId: request.id } });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({
    error: { code: 'not_found', message: 'The requested resource was not found.', requestId: request.id },
  }));
  app.get('/health', async () => ({ status: 'ok' }));
  registerAuthRoutes(app, options.pool);
  registerProjectRoutes(app, options.pool);
  registerProjectPairingRoutes(app, options.pool);
  registerSnapshotRoutes(app, options.pool, options.snapshotStorage);
  registerBillingRoutes(app,options.pool,options.depositVerifier);
  registerEconomicsRoutes(app, options.pool, options.economics ?? {});
  registerTreasuryRoutes(app, options.pool, options.uniswapTreasury);
  registerTaskRoutes(app, options.pool, options.snapshotStorage, options.releaseSigningKey);
  registerAuditRoutes(app, options.pool, options.auditIngestToken, options.auditObserver, options.snapshotStorage);
  registerEnsRoutes(app, options.ensResolver, { pool: options.pool });
  let recorderLifecycle: RecorderLifecycle | undefined;
  if (options.evidenceVault && options.recorderIngestToken && options.hcsAdapter && options.hcsTopicId) {
    const headers = { authorization: `Bearer ${options.recorderIngestToken}` };
    const post = async (url: string, payload: unknown): Promise<unknown> => {
      const response = await (app.inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify(payload) }) as unknown as Promise<{ statusCode: number; json(): unknown }>);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        const body = response.json() as { error?: { code?: string } };
        throw new Error(`Trusted recorder API request failed (${response.statusCode}:${body.error?.code ?? 'unknown'}).`);
      }
      return response.json() as unknown;
    };
    recorderLifecycle = {
      async registerSession(input) { await post('/v1/internal/evidence/sessions', input); },
      async ingestBatch(sessionId, batch, rawEvidence) { await post(`/v1/internal/evidence/sessions/${sessionId}/batches`, { batch, rawEvidence }); },
      async closeSession(sessionId, input) { await post(`/v1/internal/evidence/sessions/${sessionId}/close`, input); },
      async submitCommitment(sessionId, batchId) { return await post(`/v1/internal/evidence/sessions/${sessionId}/batches/${batchId}/commitment/submit`, {}) as { verificationState: string; topicId: string; sequenceNumber: number; consensusTimestamp: string }; },
    };
  }
  let onFrozen: OnTaskFrozen | undefined;
  if (options.autoAudit && options.auditIngestToken) {
    const auditAuth = { authorization: `Bearer ${options.auditIngestToken}`, 'content-type': 'application/json' };
    onFrozen = async ({ taskId, tenantId, result }) => {
      const sessionQuery = await options.pool.query(
        'SELECT id, status, coverage_complete, dropped_event_count FROM agentseal.evidence_sessions WHERE tenant_id=$1 AND task_id=$2 ORDER BY created_at DESC LIMIT 1',
        [tenantId, taskId],
      );
      if (!sessionQuery.rowCount) throw new Error('No retained recorder evidence session exists for audit.');
      const session = sessionQuery.rows[0] as { id: string; status: string; coverage_complete: boolean; dropped_event_count: number };
      const batches = await options.pool.query(
        'SELECT batch_id FROM agentseal.evidence_batches WHERE tenant_id=$1 AND session_id=$2 ORDER BY first_sequence ASC LIMIT 100',
        [tenantId, session.id],
      );
      const evidenceComplete = session.status === 'SEALED' && session.coverage_complete && Number(session.dropped_event_count) === 0 && batches.rowCount! > 0;
      const mandatoryChecks = [
        { id: 'patch-artifact-integrity', state: 'PASS' as const, evidenceIds: [`artifact:${result.artifactDigest}`] },
        { id: 'independent-verification', state: result.verification.exitCode === 0 ? ('PASS' as const) : ('FAIL' as const), evidenceIds: ['verification:independent'] },
        { id: 'recorder-evidence-sealed', state: evidenceComplete ? ('PASS' as const) : ('FAIL' as const), evidenceIds: [session.id, ...batches.rows.map((row) => `batch:${row.batch_id}`)] },
      ];
      const findings = result.verification.exitCode === 0
        ? []
        : [{ id: 'verification-failed', severity: 'CRITICAL' as const, title: 'Independent verification exited nonzero.', evidenceIds: ['verification:independent'] }];
      const evaluated = evaluateAudit({
        applicable: mandatoryChecks.length,
        earned: mandatoryChecks.filter((check) => check.state === 'PASS').length,
        hardViolations: [],
        mandatory: mandatoryChecks.map((check) => ({ id: check.id, state: check.state })),
        evidenceComplete,
      });
      const auditPayload = {
        tenantId,
        patchDigest: result.artifactDigest,
        evidenceSessionId: session.id,
        policyVersion: 'M07-standard-v1',
        score: evaluated.score,
        mandatoryChecks,
        findings,
        summary: `Changed ${result.changedFiles.length} file(s); verification exit ${result.verification.exitCode}; recorder session ${session.id.slice(0, 8)}.`,
      };
      const auditResponse = await (app.inject({
        method: 'POST',
        url: `/v1/internal/tasks/${taskId}/audits`,
        headers: auditAuth,
        payload: JSON.stringify(auditPayload),
      }) as unknown as Promise<{ statusCode: number; body: string }>);
      if (auditResponse.statusCode < 200 || auditResponse.statusCode >= 300) {
        throw new Error(`Trusted audit submission failed (${auditResponse.statusCode}).`);
      }
      const metering = await options.pool.query(
        'SELECT GREATEST(0, LEAST(t.runtime_limit_minutes, CEIL(EXTRACT(EPOCH FROM (now() - r.started_at)) / 60)::int)) AS elapsed_minutes FROM agentseal.tasks t JOIN agentseal.task_runs r ON r.task_id=t.id WHERE t.id=$1 AND t.tenant_id=$2',
        [taskId, tenantId],
      );
      const reservation = await options.pool.query('SELECT status FROM agentseal.credit_reservations WHERE task_id=$1 AND tenant_id=$2', [taskId, tenantId]);
      if (metering.rowCount && reservation.rows[0]?.status === 'ACTIVE') {
        await settleTaskReservation({
          tenantId,
          taskId,
          actualActiveMinutes: Number(metering.rows[0].elapsed_minutes),
          auditPerformed: true,
          executionStarted: true,
          outcome: 'COMPLETED',
        }, options.pool);
      }
    };
  }
  registerRunnerRoutes(app, options.pool, options.taskRunner, options.allowUnrecordedExecution ?? false, options.snapshotStorage, recorderLifecycle, onFrozen);
  registerEvidenceRoutes(app, options.pool, { ...(options.recorderIngestToken ? { ingestToken: options.recorderIngestToken } : {}), ...(options.evidenceVault ? { evidenceVault: options.evidenceVault } : {}), ...(options.hcsAdapter ? { hcsAdapter: options.hcsAdapter } : {}), ...(options.hcsTopicId ? { hcsTopicId: options.hcsTopicId } : {}) });
  return app;
}
