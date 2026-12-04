import assert from 'node:assert/strict';
import test from 'node:test';
import { app, fixture, pool } from './helpers.mjs';

test('M01-T03 RUNNING to APPROVED transition is rejected', async () => {
  const f = await fixture('reviewer');
  const project = await f.createProject();
  const task = await f.seedTask(project.id, 'RUNNING');
  const response = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/approve`, headers: { authorization: f.authorization }, payload: {} });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'RUNNING');
});
