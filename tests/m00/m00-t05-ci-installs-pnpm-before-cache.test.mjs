import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('M00-T05 CI installs the pinned pnpm before setup-node resolves its cache', async () => {
  const workflow = await readFile('.github/workflows/ci.yml', 'utf8');
  const pnpmAction = workflow.indexOf('uses: pnpm/action-setup@v6');
  const nodeAction = workflow.indexOf('uses: actions/setup-node@v7');

  assert.notEqual(pnpmAction, -1, 'CI must install pnpm with the supported setup action');
  assert.notEqual(nodeAction, -1, 'CI must use the supported Node setup action');
  assert.ok(pnpmAction < nodeAction, 'pnpm setup must precede setup-node pnpm caching');
  assert.match(workflow, /version:\s*10\.33\.0/, 'CI must use the locked pnpm version');
});
