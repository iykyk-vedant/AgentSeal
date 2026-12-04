import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';
import { resolve } from 'node:path';

const root = resolve('services/recorder');
test('M06 recorder workspace build exports generated TypeScript declarations for API consumers', async () => {
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const declaration = resolve(root, manifest.types);
  await assert.doesNotReject(access(declaration), 'recorder build must emit its declared TypeScript types');
  const typeText = await readFile(declaration, 'utf8');
  assert.match(typeText, /export declare function verifySignedBatch/);
});
