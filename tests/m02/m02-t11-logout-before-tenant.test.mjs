import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { app, fixture, pool } from '../m01/helpers.mjs';

test('M02-T11 a signed-in user can revoke their session before selecting a tenant', async () => {
  const f = await fixture();
  const secondTenant = randomUUID();
  try {
    await pool.query('INSERT INTO agentseal.tenants(id, name) VALUES ($1, $2)', [secondTenant, `second-${secondTenant}`]);
    await pool.query('INSERT INTO agentseal.memberships(tenant_id, user_id) VALUES ($1, $2)', [secondTenant, f.userId]);
    await pool.query("INSERT INTO agentseal.membership_roles(tenant_id, user_id, role) VALUES ($1, $2, 'reviewer')", [secondTenant, f.userId]);

    const response = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { authorization: f.authorization } });
    assert.equal(response.statusCode, 204, response.body);
    const after = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: f.authorization, 'x-tenant-id': f.tenantId } });
    assert.equal(after.statusCode, 401, after.body);
  } finally {
    await pool.query('DELETE FROM agentseal.tenants WHERE id = $1', [secondTenant]);
  }
});
