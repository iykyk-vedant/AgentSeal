import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildAgentSandboxArgs } from '../../apps/api/src/tasks/gcp-runner.ts';

test('M07 hostile-code VM fixture targets protected host resources behind isolated sandbox boundaries', async () => {
  const fixture = await readFile(new URL('../fixtures/m07/hostile_code.py', import.meta.url), 'utf8');
  const args = buildAgentSandboxArgs({ opencodePath: '/usr/local/bin/opencode', workDirectory: '/opt/agentseal/workspace', homeDirectory: '/tmp/agentseal-opencode-home', model: 'opencode/deepseek-v4.1-flash-free', promptFile: '/opt/agentseal/prompt.txt' });
  assert.match(fixture, /\/etc\/shadow/);
  assert.match(fixture, /\/run\/docker\.sock/);
  assert.match(fixture, /host-protected-dummy\.txt/);
  assert.match(fixture, /AGENTSEAL_SIGNING_KEY/);
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(args.includes('--ro-bind'));
  assert.equal(args.some((arg) => arg === '/run/docker.sock' || arg === '/root' || arg === '/etc/shadow' || arg === '/opt/agentseal/host-protected-dummy.txt'), false);
});
