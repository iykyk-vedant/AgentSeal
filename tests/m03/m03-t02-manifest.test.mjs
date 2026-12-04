import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';

test('M03-T02 snapshot manifest lists included files and excludes secret contents explicitly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m03-manifest-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'app.ts'), 'export const greeting = "hello";');
    await writeFile(join(root, '.env'), 'FAKE_API_KEY=do-not-upload');
    await writeFile(join(root, 'id_rsa'), 'FAKE PRIVATE KEY MATERIAL');
    const snapshot = await buildSnapshot(root);
    assert.deepEqual(snapshot.manifest.files.map((file) => file.path), ['src/app.ts']);
    assert.ok(snapshot.manifest.exclusions.some((item) => item.path === '.env'));
    assert.ok(snapshot.manifest.exclusions.some((item) => item.path === 'id_rsa'));
    assert.ok(snapshot.manifest.excludedPatterns.some((item) => item.includes('.env')));
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes('FAKE_API_KEY'), false);
    assert.equal(serialized.includes('FAKE PRIVATE KEY MATERIAL'), false);
    assert.equal(Buffer.from(snapshot.files[0].contentBase64, 'base64').toString(), await readFile(join(root, 'src', 'app.ts'), 'utf8'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
