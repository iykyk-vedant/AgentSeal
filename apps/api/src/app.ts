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
import { BillingError } from '@agentseal/billing/service';
import { registerRunnerRoutes, type RecorderLifecycle, type TaskRunner } from './tasks/runner.js';
import { registerEvidenceRoutes } from './evidence/routes.js';
import { registerAuditRoutes } from './tasks/audits.js';
import { registerEnsRoutes, type EnsObserverResolver } from './ens/routes.js';
import type { HcsCommitmentAdapter } from '@agentseal/recorder';
import type { EncryptedEvidenceVault } from '@agentseal/recorder';
import type { ReadOnlyObserverAdapter } from './tasks/observer-adapter.js';

export function createApp(options: { pool: Pool; snapshotStorage?: import('./projects/snapshot-storage.js').SnapshotStorage; evidenceVault?: EncryptedEvidenceVault; releaseSigningKey?: KeyObject; depositVerifier?: DepositVerifier; taskRunner?: TaskRunner; allowUnrecordedExecution?: boolean; recorderIngestToken?: string; hcsAdapter?: HcsCommitmentAdapter; hcsTopicId?: string; auditIngestToken?: string; auditObserver?: ReadOnlyObserverAdapter; ensResolver?: EnsObserverResolver }) {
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
  registerTaskRoutes(app, options.pool, options.snapshotStorage, options.releaseSigningKey);
  registerAuditRoutes(app, options.pool, options.auditIngestToken, options.auditObserver);
  registerEnsRoutes(app, options.ensResolver);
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
  registerRunnerRoutes(app, options.pool, options.taskRunner, options.allowUnrecordedExecution ?? false, options.snapshotStorage, recorderLifecycle);
  registerEvidenceRoutes(app, options.pool, { ...(options.recorderIngestToken ? { ingestToken: options.recorderIngestToken } : {}), ...(options.evidenceVault ? { evidenceVault: options.evidenceVault } : {}), ...(options.hcsAdapter ? { hcsAdapter: options.hcsAdapter } : {}), ...(options.hcsTopicId ? { hcsTopicId: options.hcsTopicId } : {}) });
  return app;
}
