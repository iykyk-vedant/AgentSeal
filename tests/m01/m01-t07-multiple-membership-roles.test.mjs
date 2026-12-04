import assert from 'node:assert/strict';
import test from 'node:test';
import { app, fixture, pool } from './helpers.mjs';

test('M01-T07 explicit reviewer grant is recognized but incomplete audits still block approval', async () => {
  const f = await fixture('developer');
  await pool.query(
    "INSERT INTO agentseal.membership_roles(tenant_id, user_id, role) VALUES ($1, $2, 'reviewer')",
    [f.tenantId, f.userId],
  );
  const project = await f.createProject();
  const task = await f.seedTask(project.id, 'REVIEW_REQUIRED');
  const me = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: f.authorization } });
  assert.deepEqual(me.json().roles.sort(), ['developer', 'reviewer']);
  const approval = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/approve`, headers: { authorization: f.authorization }, payload: { reportDigest: '0'.repeat(64), patchDigest: '1'.repeat(64), acknowledged: true } });
  assert.equal(approval.statusCode, 409, approval.body);
  assert.equal(approval.json().error.code, 'audit_required');
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'REVIEW_REQUIRED');
});
