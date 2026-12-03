import assert from 'node:assert/strict';
import test from 'node:test';
import { app, fixture } from './helpers.mjs';

test('M01-T01 tenant A cannot read or write tenant B projects and tasks', async () => {
  const f = await fixture();
  const projectA = await f.createProject();
  const taskAResponse = await f.createTask(projectA.id);
  assert.equal(taskAResponse.statusCode, 201, taskAResponse.body);
  const taskA = taskAResponse.json().task;
  const projectB = await f.createProject('other-project', f.other.tenantId, f.other.userId);
  const taskB = await f.seedTask(projectB.id, 'QUEUED', f.other.tenantId, f.other.userId);

  assert.equal((await app.inject({ method: 'GET', url: `/v1/projects/${projectA.id}`, headers: { authorization: f.authorization } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/v1/tasks/${taskA.id}`, headers: { authorization: f.authorization } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/v1/projects/${projectB.id}`, headers: { authorization: f.authorization } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/v1/tasks/${taskB.id}`, headers: { authorization: f.authorization } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/v1/projects/${projectB.id}/tasks`, headers: { authorization: f.authorization, 'idempotency-key': 'cross-tenant-create' }, payload: { prompt: 'should not persist' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/projects', headers: { authorization: f.authorization }, payload: { name: 'spoof', tenantId: f.other.tenantId } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'anonymous' } })).statusCode, 401);
  assert.ok(projectA.id);
});
