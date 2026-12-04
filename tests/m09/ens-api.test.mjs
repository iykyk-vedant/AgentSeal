import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../../apps/api/src/app.ts';
import { pool } from '../m05/helpers.mjs';
import { createEnsObserverResolver } from '../../packages/ens/src/index.ts';
const observerApp = createApp({ pool, ensResolver: createEnsObserverResolver({
  chainId: 11155111, rpcUrl: 'https://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111',
  client: {
    normalize: (name) => name.toLowerCase(),
    resolveAddress: async (name) => name === 'observer.eth' ? '0x1111111111111111111111111111111111111111' : null,
    resolveText: async (name, key) => name === 'observer.eth' ? ({
      'com.agentseal.endpoint': 'https://observer.example/api',
      'com.agentseal.payment.chain': 'hedera-testnet',
      'com.agentseal.payment.asset': 'HBAR',
    })[key] ?? null : null,
  },
}) });
await observerApp.ready();
test('M09 API resolves observer identity dynamically and never fabricates an unverified profile', async () => {
  const verified = await observerApp.inject({ method: 'GET', url: '/v1/observers/Observer.eth' });
  assert.equal(verified.statusCode, 200, verified.body);
  assert.equal(verified.json().observer.verified, false);
  assert.ok(verified.json().observer.records.some((record) => record.key === 'agent-endpoint[web]' && record.value === null));
  assert.ok(verified.json().observer.records.some((record) => record.key === 'com.agentseal.endpoint' && record.value === 'https://observer.example/api'));
  const unknown = await observerApp.inject({ method: 'GET', url: '/v1/observers/unknown.eth' });
  assert.equal(unknown.json().observer.verified, false);
  assert.equal(unknown.json().observer.endpoint, null);
});
test.after(async () => { await observerApp.close(); });
