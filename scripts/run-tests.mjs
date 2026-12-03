import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

async function findTests(directory) {
  const tests = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) tests.push(...await findTests(path));
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) tests.push(path);
  }
  return tests;
}

const testRoot = resolve(process.env.AGENTSEAL_TEST_ROOT ?? 'tests');
const tests = (await findTests(testRoot)).sort();
if (tests.length === 0) {
  console.error(`No tests found under ${testRoot}.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...tests], { stdio: 'inherit' });
if (result.error) {
  console.error(`Test runner could not start: ${result.error.message}`);
  process.exit(2);
}
process.exit(result.status ?? 2);
