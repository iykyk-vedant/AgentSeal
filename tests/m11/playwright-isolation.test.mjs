import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
test('M11-T03 browser runners isolate Next build output from a concurrently running local dashboard', async () => {
  const [main, auth] = await Promise.all([
    readFile(new URL('../../apps/dashboard/playwright.config.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/dashboard/playwright.auth.config.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(main, /AGENTSEAL_NEXT_DIST_DIR:\s*['"]\.next-e2e['"]/);
  assert.match(main, /reuseExistingServer:\s*false/);
  assert.match(main, /port 3105/);
  assert.match(auth, /AGENTSEAL_NEXT_DIST_DIR:\s*['"]\.next-e2e-auth['"]/);
  assert.match(auth, /reuseExistingServer:\s*false/);
  assert.match(auth, /:3103\/health/);
  assert.match(auth, /PORT:\s*['"]3103['"]/);
  assert.match(auth, /port 3104/);
});
