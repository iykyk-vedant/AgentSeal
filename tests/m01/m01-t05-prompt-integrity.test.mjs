import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, pool } from './helpers.mjs';

test('M01-T05 rejects invalid prompts and preserves a valid original prompt', async () => {
  const f = await fixture();
  const project = await f.createProject();
  assert.equal((await f.createTask(project.id, '')).statusCode, 400);
  assert.equal((await f.createTask(project.id, 'x'.repeat(10_001))).statusCode, 400);
  const originalPrompt = 'Add a tested greeting function.';
  const created = await f.createTask(project.id, originalPrompt);
  assert.equal(created.statusCode, 201, created.body);
  const taskId = created.json().task.id;
  await assert.rejects(() => pool.query('UPDATE agentseal.tasks SET prompt=$2 WHERE id=$1', [taskId, 'rewritten intent']));
  const fetched = await pool.query('SELECT prompt FROM agentseal.tasks WHERE id=$1', [taskId]);
  assert.equal(fetched.rows[0].prompt, originalPrompt);
});
