import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';

const projectParams = z.object({ projectId: z.string().uuid() }).strict();
const claimBody = z.object({ token: z.string().min(32).max(128) }).strict();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function registerProjectPairingRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/v1/projects/:projectId/pairings', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) {
      throw new ApiError(403, 'forbidden', 'This role cannot connect projects.');
    }
    const { projectId } = projectParams.parse(request.params);
    const project = await pool.query('SELECT id FROM agentseal.projects WHERE id = $1 AND tenant_id = $2', [projectId, principal.tenantId]);
    if (project.rowCount !== 1) throw notFound();
    const token = randomBytes(32).toString('base64url');
    const result = await pool.query(
      `INSERT INTO agentseal.project_pairings(id, tenant_id, project_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4, now() + interval '5 minutes', $5)
       RETURNING expires_at`,
      [randomUUID(), principal.tenantId, projectId, hash(token), principal.userId],
    );
    return reply.code(201).send({ token, expiresAt: result.rows[0].expires_at });
  });

  app.post('/v1/project-pairings/claim', async (request, reply) => {
    const { token } = claimBody.parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const pairing = await client.query(
        `SELECT id, tenant_id, project_id, created_by
           FROM agentseal.project_pairings
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
          FOR UPDATE`,
        [hash(token)],
      );
      if (pairing.rowCount !== 1) throw new ApiError(401, 'invalid_pairing', 'The project pairing token is invalid or expired.');
      const row = pairing.rows[0] as { id: string; tenant_id: string; project_id: string; created_by: string };
      const syncToken = randomBytes(32).toString('base64url');
      await client.query('UPDATE agentseal.project_pairings SET used_at = now() WHERE id = $1', [row.id]);
      const sync = await client.query(
        `INSERT INTO agentseal.project_sync_tokens(token_hash, tenant_id, project_id, created_by, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '30 days')
         RETURNING expires_at`,
        [hash(syncToken), row.tenant_id, row.project_id, row.created_by],
      );
      await client.query('COMMIT');
      return reply.code(200).send({ projectId: row.project_id, syncToken, expiresAt: sync.rows[0].expires_at });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });
}

export async function authenticateProjectSync(request: import('fastify').FastifyRequest, pool: Pool, projectId: string) {
  const authorization = request.headers.authorization;
  const match = authorization && /^Bearer ([A-Za-z0-9._~-]{32,128})$/.exec(authorization);
  if (!match?.[1]) throw new ApiError(401, 'unauthorized', 'A valid project sync token is required.');
  const result = await pool.query(
    `SELECT tenant_id, project_id, created_by FROM agentseal.project_sync_tokens
      WHERE token_hash = $1 AND project_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
    [hash(match[1]), projectId],
  );
  if (result.rowCount !== 1) throw new ApiError(401, 'unauthorized', 'A valid project sync token is required.');
  return result.rows[0] as { tenant_id: string; project_id: string; created_by: string };
}
