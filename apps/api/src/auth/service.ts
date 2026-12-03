import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { ApiError } from '../errors.js';

const scrypt = promisify(scryptCallback);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface Principal {
  userId: string;
  tenantId: string;
  roles: Array<'owner' | 'developer' | 'reviewer' | 'auditor'>;
  tokenHash: string;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('base64url');
  const derived = await scrypt(password, salt, 32) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, expectedHex] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !expectedHex || !/^[a-f0-9]{64}$/i.test(expectedHex)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = await scrypt(password, salt, expected.length) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function authenticate(request: FastifyRequest, pool: Pool): Promise<Principal> {
  const authorization = request.headers.authorization;
  const match = authorization && /^Bearer ([A-Za-z0-9._~-]{16,512})$/.exec(authorization);
  const token = match?.[1];
  if (!token) throw new ApiError(401, 'unauthorized', 'A valid bearer session is required.');

  const tokenHash = hashSessionToken(token);
  const tenantHeader = request.headers['x-tenant-id'];
  if (Array.isArray(tenantHeader)) throw new ApiError(400, 'invalid_tenant', 'Select one tenant.');
  if (tenantHeader && !uuidPattern.test(tenantHeader)) throw new ApiError(400, 'invalid_tenant', 'The tenant ID is invalid.');

  const query = tenantHeader
    ? `SELECT s.user_id, m.tenant_id, array_agg(mr.role ORDER BY mr.role) AS roles
         FROM agentseal.sessions s
         JOIN agentseal.memberships m ON m.user_id = s.user_id
         JOIN agentseal.membership_roles mr ON mr.tenant_id = m.tenant_id AND mr.user_id = m.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND m.tenant_id = $2
        GROUP BY s.user_id, m.tenant_id
        LIMIT 2`
    : `SELECT s.user_id, m.tenant_id, array_agg(mr.role ORDER BY mr.role) AS roles
         FROM agentseal.sessions s
         JOIN agentseal.memberships m ON m.user_id = s.user_id
         JOIN agentseal.membership_roles mr ON mr.tenant_id = m.tenant_id AND mr.user_id = m.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()
        GROUP BY s.user_id, m.tenant_id
        LIMIT 2`;
  const result = await pool.query(query, tenantHeader ? [tokenHash, tenantHeader] : [tokenHash]);
  if (result.rows.length === 0) throw new ApiError(401, 'unauthorized', 'A valid bearer session is required.');
  if (result.rows.length > 1) throw new ApiError(400, 'tenant_selection_required', 'Select a tenant with the x-tenant-id header.');

  const row = result.rows[0] as { user_id: string; tenant_id: string; roles: Principal['roles'] };
  return { userId: row.user_id, tenantId: row.tenant_id, roles: row.roles, tokenHash };
}
