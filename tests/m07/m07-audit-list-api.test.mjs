import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { app, createTask, fixture, pool } from '../m05/helpers.mjs';

test('M07 audit list is authenticated and scoped to the caller organization', async () => {
  const owner = await fixture({ snapshot: false });
  const task = (await createTask(owner)).json().task;
  const reportDigest = 'a'.repeat(64);
  await pool.query(`INSERT INTO agentseal.audit_reports(id,tenant_id,task_id,patch_digest,report_digest,policy_version,score,evidence_complete,commitment_state,mandatory_checks,findings,report,status)
    VALUES($1,$2,$3,$4,$5,'test-policy',91,false,'PENDING','[]'::jsonb,'[]'::jsonb,'{}'::jsonb,'BLOCKED')`, [randomUUID(), owner.tenantId, task.id, 'b'.repeat(64), reportDigest]);

  const unauthorized = await app.inject({ method: 'GET', url: '/v1/audits' });
  assert.equal(unauthorized.statusCode, 401);
  const response = await app.inject({ method: 'GET', url: '/v1/audits', headers: owner.headers });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().audits.length, 1);
  assert.equal(response.json().audits[0].reportDigest, reportDigest);
  assert.equal(response.json().audits[0].status, 'BLOCKED');

  const other = await fixture({ snapshot: false });
  const foreign = await app.inject({ method: 'GET', url: '/v1/audits', headers: other.headers });
  assert.equal(foreign.statusCode, 200, foreign.body);
  assert.equal(foreign.json().audits.some((item) => item.reportDigest === reportDigest), false);

  const developer = await fixture({ snapshot: false, role: 'developer' });
  const denied = await app.inject({ method: 'GET', url: '/v1/audits', headers: developer.headers });
  assert.equal(denied.statusCode, 403);
});
