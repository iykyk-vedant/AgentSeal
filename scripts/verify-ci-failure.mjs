import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const fixtureRoot = await mkdtemp(join(tmpdir(), 'agentseal-ci-failure-'));
try {
  await writeFile(join(fixtureRoot, 'intentional-failure.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "assert.fail('M00-T02 intentional failure');",
    '',
  ].join('\n'), 'utf8');

  const env = { ...process.env, AGENTSEAL_TEST_ROOT: fixtureRoot };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['scripts/run-tests.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
  const output = result.stdout + result.stderr;
  if (result.error) throw result.error;
  if (result.status === 0 || !output.includes('M00-T02 intentional failure')) {
    console.error('M00-T02 failed: AgentSeal test runner did not reject the injected failing fixture.');
    process.exitCode = 1;
  } else {
    console.log('M00-T02 passed: AgentSeal test runner rejected an injected failing fixture.');
  }
} finally {
  await rm(fixtureRoot, { recursive: true, force: true });
}
