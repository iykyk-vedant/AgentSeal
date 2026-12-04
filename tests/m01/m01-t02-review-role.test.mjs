import assert from 'node:assert/strict';
import test from 'node:test';
import { app, fixture, pool } from './helpers.mjs';

test('M01-T02 developer without reviewer membership cannot approve', async () => {
  const f = await fixture('developer');
  const project = await f.createProject();
  const task = await f.seedTask(project.id);
  const response = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/approve`, headers: { authorization: f.authorization }, payload: {} });
  assert.equal(response.statusCode, 403, response.body);
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'QUEUED');
});
