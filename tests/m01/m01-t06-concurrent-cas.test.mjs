import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, pool } from './helpers.mjs';
import { transitionTask } from '../../apps/api/src/tasks/service.ts';

test('M01-T06 concurrent expected-state transitions admit exactly one winner', async () => {
  const f = await fixture();
  const project = await f.createProject();
  const task = await f.seedTask(project.id);
  const outcomes = await Promise.all([
    transitionTask({ tenantId: f.tenantId, taskId: task.id, expectedState: 'QUEUED', nextState: 'RUNNING', actorUserId: f.userId }, pool),
    transitionTask({ tenantId: f.tenantId, taskId: task.id, expectedState: 'QUEUED', nextState: 'RUNNING', actorUserId: f.userId }, pool),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.changed).length, 1);
  assert.equal(outcomes.filter((outcome) => !outcome.changed).length, 1);
});
