import assert from 'node:assert/strict';
import test from 'node:test';
const module = await import('../../packages/hedera/src/deposit.ts').catch(() => undefined);
const transaction = {
  transactions: [{ transaction_id: '0.0.123-1764000000-000000001', consensus_timestamp: '1764000000.000000001', result: 'SUCCESS', transfers: [], token_transfers: [
    { token_id: '0.0.999', account: '0.0.123', amount: -1250000 },
    { token_id: '0.0.999', account: '0.0.456', amount: 1250000 },
  ] }],
};
function setup(body = transaction) {
  assert.ok(module, 'M08 requires an explicit Hedera Mirror Node deposit verifier');
  return module.createHederaDepositVerifier({ network: 'testnet', mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com', tokenId: '0.0.999', tokenDecimals: 6, recipientsByTenant: { 'tenant-a': '0.0.456' }, fetcher: async () => new Response(JSON.stringify(body), { status: 200 }) });
}
test('M08-T01 verified stablecoin receipt credits only exact configured tenant recipient and network', async () => {
  const receipt = await setup().verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' });
  assert.deepEqual(receipt && { network: receipt.network, asset: receipt.asset, transactionId: receipt.transactionId, recipient: receipt.recipient, amountCents: receipt.amountCents }, { network: 'testnet', asset: '0.0.999', transactionId: '0.0.123@1764000000.000000001', recipient: '0.0.456', amountCents: 125 });
});
test('M08-T01 wrong network, token, recipient, failed transaction, and invalid amount fail closed', async () => {
  const verifier = setup();
  assert.equal(await verifier.verify({ tenantId: 'tenant-a', network: 'mainnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], result: 'INVALID_SIGNATURE' }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: transaction.transactions[0].token_transfers.map((entry) => ({ ...entry, token_id: '0.0.998' })) }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: transaction.transactions[0].token_transfers.map((entry) => ({ ...entry, account: '0.0.789' })) }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: [{ token_id: '0.0.999', account: '0.0.123', amount: -1250001 }, { token_id: '0.0.999', account: '0.0.456', amount: 1250001 }] }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
});
