import assert from 'node:assert/strict';
import test from 'node:test';
import { app, createTask, fixture, pool } from '../m05/helpers.mjs';
test('M07-T05 approval is denied until an evidence-complete audit report is ready', async () => {
  const actor = await fixture({ snapshot: false });
  const task = (await createTask(actor)).json().task;
  await pool.query("UPDATE agentseal.tasks SET state='REVIEW_REQUIRED' WHERE id=$1 AND tenant_id=$2", [task.id, actor.tenantId]);
  const response = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/approve`, headers: actor.headers, payload: { reportDigest: '0'.repeat(64), patchDigest: '1'.repeat(64), acknowledged: true } });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().error.code, 'audit_required');
  const state = await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1 AND tenant_id=$2', [task.id, actor.tenantId]);
  assert.equal(state.rows[0].state, 'REVIEW_REQUIRED');
});
