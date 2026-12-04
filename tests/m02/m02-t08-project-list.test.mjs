import assert from 'node:assert/strict';
import test from 'node:test';
import { app, fixture } from '../m01/helpers.mjs';

test('M02-T08 project overview lists only authenticated tenant projects', async () => {
  const f = await fixture();
  const own = await f.createProject('visible-project');
  await f.createProject('foreign-project', f.other.tenantId, f.other.userId);
  const response = await app.inject({ method: 'GET', url: '/v1/projects', headers: { authorization: f.authorization } });
  assert.equal(response.statusCode, 200, response.body);
  const payload = response.json();
  assert.equal(payload.projects.length, 1);
  assert.equal(payload.projects[0].id, own.id);
  assert.equal(payload.projects[0].name, 'visible-project');
  assert.equal(payload.projects[0].tenant_id, f.tenantId);
});
