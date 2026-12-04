import assert from 'node:assert/strict';
import test from 'node:test';
const ens = await import('../../packages/ens/src/index.ts').catch(() => undefined);
function api() { assert.ok(ens, 'M09 must resolve ENS records through an ENSv2-compatible Universal Resolver'); return ens; }
function stub(overrides = {}) {
  return { normalize: (name) => name.trim().toLowerCase(), async resolveAddress(name) { assert.equal(name, 'observer.eth'); return '0x1111111111111111111111111111111111111111'; }, async resolveText(_name, key) { return ({ 'com.agentseal.endpoint': 'https://observer.example/', 'com.agentseal.payment.chain': 'hedera-testnet', 'com.agentseal.payment.asset': '0.0.999', ...overrides })[key] ?? null; } };
}
test('M09-T03/T06 legacy endpoint and payment records stay unverified without draft ENSIP identity keys', async () => {
  const resolver = api().createEnsObserverResolver({ chainId: 11155111, rpcUrl: 'https://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111', client: stub() });
  const result = await resolver.lookup('Observer.eth');
  assert.equal(result.verified, false);
  assert.equal(result.normalizedName, 'observer.eth');
  assert.equal(result.endpoint, 'https://observer.example/');
  assert.deepEqual(result.payment, { chain: 'hedera-testnet', asset: '0.0.999' });
  assert.ok(result.reasons.includes('missing_agent_context'));
  assert.ok(result.reasons.includes('missing_agent_endpoint_web'));
  assert.ok(result.reasons.includes('missing_payment_preference'));
  assert.ok(result.reasons.includes('missing_account_association_proof'));
  assert.ok(result.reasons.includes('ensip25_registry_inputs_missing'));
});
test('M09-T05 mismatched signer, invalid endpoint, and missing payment preference stay unverified', async () => {
  const wrongOwner = api().createEnsObserverResolver({ chainId: 11155111, rpcUrl: 'https://rpc.example', expectedAddress: '0x2222222222222222222222222222222222222222', client: stub() });
  assert.equal((await wrongOwner.lookup('observer.eth')).verified, false);
  const badEndpoint = api().createEnsObserverResolver({ chainId: 11155111, rpcUrl: 'https://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111', client: stub({ 'com.agentseal.endpoint': 'http://observer.example' }) });
  assert.equal((await badEndpoint.lookup('observer.eth')).verified, false);
  const missingPayment = api().createEnsObserverResolver({ chainId: 11155111, rpcUrl: 'https://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111', client: stub({ 'com.agentseal.payment.asset': null }) });
  assert.equal((await missingPayment.lookup('observer.eth')).verified, false);
});
test('M09 resolver refuses unsupported chain and unsafe RPC URL', () => {
  assert.throws(() => api().createEnsObserverResolver({ chainId: 10, rpcUrl: 'https://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111', client: stub() }), /chain/i);
  assert.throws(() => api().createEnsObserverResolver({ chainId: 1, rpcUrl: 'http://rpc.example', expectedAddress: '0x1111111111111111111111111111111111111111', client: stub() }), /HTTPS/i);
});
