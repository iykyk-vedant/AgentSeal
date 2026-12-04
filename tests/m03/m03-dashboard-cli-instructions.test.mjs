import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { buildProjectCliCommands, resolveCliApiUrl } = require('../../apps/dashboard/lib/cli-instructions.ts');

test('M03 resolves CLI API origin from AGENTSEAL_PUBLIC_API_URL / AGENTSEAL_API_ORIGIN and builds matching steps', () => {
  assert.equal(resolveCliApiUrl({}), 'http://127.0.0.1:3000');
  assert.equal(resolveCliApiUrl({ AGENTSEAL_API_ORIGIN: 'https://agentseal-api.onrender.com/' }), 'https://agentseal-api.onrender.com');
  assert.equal(
    resolveCliApiUrl({ AGENTSEAL_API_ORIGIN: 'http://internal-api:3000', AGENTSEAL_PUBLIC_API_URL: 'https://api.agentseal.example/ignored-path' }),
    'https://api.agentseal.example',
  );
  assert.equal(resolveCliApiUrl({ AGENTSEAL_API_ORIGIN: 'not-a-url' }), 'http://127.0.0.1:3000');

  const commands = buildProjectCliCommands('1942f94e-c8a3-4d9d-8dd1-f58ccbcb3e9e', 'https://agentseal-api.onrender.com');
  assert.equal(commands.steps[0]?.command, 'pnpm agentseal login --api-url https://agentseal-api.onrender.com');
  assert.equal(commands.steps[1]?.command, 'pnpm agentseal connect --project 1942f94e-c8a3-4d9d-8dd1-f58ccbcb3e9e --path .');
  assert.equal(commands.text, commands.steps.map((step) => step.command).join('\n'));
});

test('M03 projects page resolves dynamic runtime API origin for CLI instructions instead of hardcoding 127.0.0.1:3000', async () => {
  const pageSource = await readFile(new URL('../../apps/dashboard/app/projects/page.tsx', import.meta.url), 'utf8');
  const clientSource = await readFile(new URL('../../apps/dashboard/app/projects/projects-client.tsx', import.meta.url), 'utf8');
  assert.match(pageSource, /export const dynamic = ['"]force-dynamic['"]/, 'Projects page must read runtime AGENTSEAL_API_ORIGIN rather than freezing localhost at build time');
  assert.match(pageSource, /<ProjectsClient\b[^>]*\bapiUrl=/, 'Projects page must pass resolved CLI API URL to ProjectsClient');
  assert.doesNotMatch(clientSource, /http:\/\/127\.0\.0\.1:3000\\n/, 'copyCommands must not hardcode 127.0.0.1:3000 when a deployed API URL is configured');
  assert.doesNotMatch(clientSource, /<code>pnpm agentseal login --api-url http:\/\/127\.0\.0\.1:3000<\/code>/, 'rendered CLI instructions must use the passed apiUrl prop');
});

test('M03 CLI resolves relative connect --path against pnpm INIT_CWD when run via @agentseal/cli wrapper', async () => {
  const cliSource = await readFile(new URL('../../packages/cli/src/index.ts', import.meta.url), 'utf8');
  assert.match(cliSource, /INIT_CWD/, 'CLI connect must honor pnpm INIT_CWD so --path . does not resolve inside packages/cli');
  assert.match(cliSource, /@agentseal\/cli/, 'CLI INIT_CWD handling must scope to pnpm @agentseal/cli wrapper invocations');
});
