import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('M00-T06 CI provisions the isolated PostgreSQL databases required by integration tests', async () => {
  const workflow = await readFile('.github/workflows/ci.yml', 'utf8');
  const packageJson = JSON.parse(await readFile('package.json', 'utf8'));

  assert.match(workflow, /services:\s*\n\s+postgres:/, 'CI must start its own PostgreSQL service');
  assert.match(workflow, /ports:\s*\n\s+-\s+55432:5432/, 'CI must expose PostgreSQL on the test harness loopback port');
  assert.match(workflow, /health-cmd\s+"pg_isready/, 'CI must wait for PostgreSQL readiness');
  assert.match(workflow, /PGPASSWORD:\s*postgres/, 'CI must provide the ephemeral service password expected by the helpers');
  assert.match(workflow, /run:\s*pnpm db:test:prepare/, 'CI must create the per-suite test databases before tests run');
  assert.equal(packageJson.scripts['db:test:prepare'], 'node scripts/prepare-test-databases.mjs');
});
