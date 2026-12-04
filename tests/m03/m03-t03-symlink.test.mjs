import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';

test('M03-T03 snapshot refuses a symlink that escapes the selected project root', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'agentseal-m03-link-'));
  const root = join(parent, 'repo');
  const outside = join(parent, 'outside');
  try {
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(outside, 'leak.txt'), 'outside-scope-data');
    await symlink(outside, join(root, 'external-dir'), 'junction');
    await assert.rejects(() => buildSnapshot(root), /symlink.*outside|escapes.*project/i);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
