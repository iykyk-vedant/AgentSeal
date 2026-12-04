import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnsObserverResolver } from '../../packages/ens/src/index.ts';

test('M09 reports exact draft-standard record keys and never upgrades legacy custom records to verified ENSIP identity', async () => {
  const requested = [];
  const resolver = createEnsObserverResolver({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    expectedAddress: '0xf4746d97667cd6bbb08d80fb389b604bafcaefc5',
    client: {
      normalize: (name) => name.toLowerCase(),
      resolveAddress: async () => '0xF4746D97667cD6bBB08d80FB389b604BaFcaEFC5',
      resolveText: async (_name, key) => {
        requested.push(key);
        return ({
          'agent-context': null,
          'agent-endpoint[web]': null,
          'payment-preference': null,
          'accounts[11155111]': null,
          'accounts[11155111][0xf4746d97667cd6bbb08d80fb389b604bafcaefc5]': null,
          'com.agentseal.endpoint': 'https://api.agentseal.example',
          'com.agentseal.payment.chain': 'hedera-testnet',
          'com.agentseal.payment.asset': 'HBAR',
        })[key] ?? null;
      },
    },
  });
  const result = await resolver.lookup('AgentSeal.eth');
  assert.equal(result.address?.toLowerCase(), '0xf4746d97667cd6bbb08d80fb389b604bafcaefc5');
  assert.equal(result.verified, false);
  assert.deepEqual(result.records.find((record) => record.key === 'agent-context'), { key: 'agent-context', value: null, standard: 'ENSIP-26' });
  assert.deepEqual(result.records.find((record) => record.key === 'agent-endpoint[web]'), { key: 'agent-endpoint[web]', value: null, standard: 'ENSIP-26' });
  assert.deepEqual(result.records.find((record) => record.key === 'payment-preference'), { key: 'payment-preference', value: null, standard: 'ENSIP-31' });
  assert.ok(requested.includes('accounts[11155111]'));
  assert.ok(requested.includes('accounts[11155111][0xf4746d97667cd6bbb08d80fb389b604bafcaefc5]'));
  assert.ok(result.reasons.includes('missing_agent_context'));
  assert.ok(result.reasons.includes('missing_account_association_proof'));
  assert.equal(result.endpoint, 'https://api.agentseal.example/');
  assert.deepEqual(result.payment, { chain: 'hedera-testnet', asset: 'HBAR' });
});
