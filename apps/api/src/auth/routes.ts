import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { ApiError } from '../errors.js';
import { authenticate, createSessionToken, hashSessionToken, verifyPassword } from './service.js';

const loginSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(1024) }).strict();

export function registerAuthRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/v1/auth/login', async (request, reply) => {
    const input = loginSchema.parse(request.body);
    const result = await pool.query(
      'SELECT id, password_hash FROM agentseal.users WHERE lower(email) = lower($1) LIMIT 1',
      [input.email],
    );
    const user = result.rows[0] as { id: string; password_hash: string } | undefined;
    if (!user || !(await verifyPassword(input.password, user.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
    }

    const memberships = await pool.query(
      `SELECT m.tenant_id, t.name AS tenant_name, array_agg(mr.role ORDER BY mr.role) AS roles
         FROM agentseal.memberships m JOIN agentseal.tenants t ON t.id = m.tenant_id
         JOIN agentseal.membership_roles mr ON mr.tenant_id = m.tenant_id AND mr.user_id = m.user_id
        WHERE m.user_id = $1 GROUP BY m.tenant_id, t.name, m.created_at ORDER BY m.created_at`,
      [user.id],
    );
    if (memberships.rows.length === 0) throw new ApiError(403, 'membership_required', 'The account has no active tenant membership.');

    const opaqueSession = createSessionToken();
    await pool.query(
      `INSERT INTO agentseal.sessions(token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + interval '12 hours')`,
      [hashSessionToken(opaqueSession), user.id],
    );
    return reply.code(200).send({ sessionToken: opaqueSession, expiresInSeconds: 43200, memberships: memberships.rows });
  });

  app.get('/v1/auth/me', async (request) => {
    const principal = await authenticate(request, pool);
    return { userId: principal.userId, tenantId: principal.tenantId, roles: principal.roles };
  });

  app.post('/v1/auth/logout', async (request, reply) => {
    const authorization = request.headers.authorization;
    const match = authorization && /^Bearer ([A-Za-z0-9._~-]{16,512})$/.exec(authorization);
    if (!match || !match[1]) throw new ApiError(401, 'unauthorized', 'A valid bearer session is required.');
    const revoked = await pool.query('DELETE FROM agentseal.sessions WHERE token_hash = $1', [hashSessionToken(match[1])]);
    if (revoked.rowCount !== 1) throw new ApiError(401, 'unauthorized', 'A valid bearer session is required.');
    return reply.code(204).send();
  });
}
