import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, scryptSync } from 'node:crypto';
import { app, fixture, pool } from './helpers.mjs';
import { buildPoolConfig } from '../../apps/api/src/db.ts';

test('M01 database configuration requires TLS for remote Postgres and retains Neon hostname verification', () => {
  const config = buildPoolConfig('postgresql://owner:sample@db.neon.tech/neondb?sslmode=require&channel_binding=require', '192.0.2.4');
  assert.equal(config.host, '192.0.2.4');
  assert.equal(config.database, 'neondb');
  assert.deepEqual(config.ssl, { rejectUnauthorized: true, servername: 'db.neon.tech' });
  assert.equal(config.enableChannelBinding, true);
  assert.throws(() => buildPoolConfig('postgresql://owner:sample@db.neon.tech/neondb'), /must require TLS/);
  assert.throws(() => buildPoolConfig('postgresql://owner:sample@db.neon.tech/neondb?sslmode=require', 'not-an-ip'), /must be an IP address/);
});

test('M01 authentication rejects missing and unknown bearer sessions', async () => {
  const missing = await app.inject({ method: 'GET', url: '/v1/projects/00000000-0000-4000-8000-000000000000' });
  assert.equal(missing.statusCode, 401, missing.body);
  assert.equal(missing.json().error.code, 'unauthorized');
  assert.match(missing.json().error.requestId, /^[\w-]{8,}$/);
  const unknown = await app.inject({ method: 'GET', url: '/v1/projects/00000000-0000-4000-8000-000000000000', headers: { authorization: 'Bearer invalid-random-session' } });
  assert.equal(unknown.statusCode, 401, unknown.body);
});

test('M01 authentication issues an opaque session for a valid password and revokes it on logout', async () => {
  const f = await fixture();
  const fixturePhrase = 'fixture-password-123';
  const salt = randomBytes(16).toString('base64url');
  const derivedVerifier = `scrypt$${salt}$${scryptSync(fixturePhrase, salt, 32).toString('hex')}`;
  await pool.query('UPDATE agentseal.users SET password_hash=$2 WHERE id=$1', [f.userId, derivedVerifier]);

  const badLogin = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: `${f.userId}@example.test`, password: 'wrong-password' } });
  assert.equal(badLogin.statusCode, 401);
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: `${f.userId}@example.test`, password: fixturePhrase } });
  assert.equal(login.statusCode, 200, login.body);
  const token = login.json().sessionToken;
  assert.equal(typeof token, 'string');
  const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': f.tenantId };
  assert.equal((await app.inject({ method: 'GET', url: '/v1/auth/me', headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers })).statusCode, 204);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/auth/me', headers })).statusCode, 401);
});
