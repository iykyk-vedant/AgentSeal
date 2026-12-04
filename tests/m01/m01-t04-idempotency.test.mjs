import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './helpers.mjs';

test('M01-T04 repeated idempotency key and request returns the same task ID', async () => {
  const f = await fixture();
  const project = await f.createProject();
  const key = 'same-request-key-0001';
  const first = await f.createTask(project.id, 'Add a tested greeting function.', key);
  const second = await f.createTask(project.id, 'Add a tested greeting function.', key);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(first.json().task.id, second.json().task.id);
  const conflict = await f.createTask(project.id, 'Different prompt.', key);
  assert.equal(conflict.statusCode, 409, conflict.body);
});
