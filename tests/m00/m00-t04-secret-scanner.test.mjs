import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('M00-T04 secret scanner rejects a synthetic credential fixture', () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'agentseal-secret-fixture-'));
  try {
    mkdirSync(fixtureRoot, { recursive: true });
    const fixture = join(fixtureRoot, 'fake.env');
    writeFileSync(fixture, `API_KEY=${'fake'}${'1234567890abcdef'}\n`, 'utf8');
    const result = spawnSync(process.execPath, ['scripts/secret-scan.mjs', fixtureRoot], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.equal(result.status, 1, `expected rejection; stdout=${result.stdout}; stderr=${result.stderr}`);
    assert.match(result.stderr, /fake\.env/);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('M00-T04 Neon smoke evidence keeps its deliberately fake password out of static assignment patterns', () => {
  const fixture = join(root, '.agentseal/evidence/NEON/runtime-api-smoke.mjs');
  const result = spawnSync(process.execPath, ['scripts/secret-scan.mjs', fixture], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `the smoke test uses a synthetic credential, not a stored secret; stdout=${result.stdout}; stderr=${result.stderr}`);
});

test('secret scan skips generated isolated Next output', () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'agentseal-generated-output-'));
  try {
    const generated = join(fixtureRoot, '.next-m05');
    mkdirSync(generated, { recursive: true });
    writeFileSync(join(generated, 'bundle.js'), `const test = '${['-----BEGIN ', 'PRIVATE KEY-----'].join('')}';\n`, 'utf8');
    const result = spawnSync(process.execPath, ['scripts/secret-scan.mjs', fixtureRoot], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, `generated bundles are not source inputs; stdout=${result.stdout}; stderr=${result.stderr}`);
  } finally { rmSync(fixtureRoot, { recursive: true, force: true }); }
});
