import assert from 'node:assert/strict';
import test from 'node:test';
const module = await import('../../packages/hedera/src/deposit.ts').catch(() => undefined);
const transaction = {
  transactions: [{ transaction_id: '0.0.123-1764000000-000000001', payer_account_id: '0.0.123', consensus_timestamp: '1764000000.000000001', result: 'SUCCESS', transfers: [], token_transfers: [
    { token_id: '0.0.999', account: '0.0.123', amount: -1250000 },
    { token_id: '0.0.999', account: '0.0.456', amount: 1250000 },
  ] }],
};
function setup(body = transaction, externalPayersByTenant = { 'tenant-a': ['0.0.123'] }) {
  assert.ok(module, 'M08 requires an explicit Hedera Mirror Node deposit verifier');
  return module.createHederaDepositVerifier({ network: 'testnet', mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com', tokenId: '0.0.999', tokenDecimals: 6, recipientsByTenant: { 'tenant-a': '0.0.456' }, externalPayersByTenant, fetcher: async () => new Response(JSON.stringify(body), { status: 200 }) });
}
test('M08-T01 verified stablecoin receipt credits only exact configured tenant recipient and network', async () => {
  const receipt = await setup().verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' });
  assert.deepEqual(receipt && { network: receipt.network, asset: receipt.asset, transactionId: receipt.transactionId, recipient: receipt.recipient, payerAccount: receipt.payerAccount, amountCents: receipt.amountCents }, { network: 'testnet', asset: '0.0.999', transactionId: '0.0.123@1764000000.000000001', recipient: '0.0.456', payerAccount: '0.0.123', amountCents: 125 });
});
test('M08-T02 only credits an external tenant-allowlisted HTS payer matching the token debit source', async () => {
  const verify = (body) => setup(body).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' });
  assert.equal(await verify({ transactions: [{ ...transaction.transactions[0], payer_account_id: undefined }] }), null, 'missing payer identity must fail closed');
  assert.equal(await verify({ transactions: [{ ...transaction.transactions[0], payer_account_id: '0.0.789', token_transfers: [{ token_id: '0.0.999', account: '0.0.789', amount: -1250000 }, { token_id: '0.0.999', account: '0.0.456', amount: 1250000 }] }] }), null, 'unknown payer must not receive credits');
  assert.equal(await verify({ transactions: [{ ...transaction.transactions[0], payer_account_id: '0.0.123', token_transfers: [{ token_id: '0.0.999', account: '0.0.789', amount: -1250000 }, { token_id: '0.0.456', account: '0.0.456', amount: 1250000 }] }] }), null, 'HTS debit source must match the allowlisted payer');
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], payer_account_id: '0.0.456', token_transfers: [{ token_id: '0.0.999', account: '0.0.456', amount: -1250000 }, { token_id: '0.0.999', account: '0.0.456', amount: 1250000 }] }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null, 'recipient self-payment must not receive credits');
  assert.equal(await verify({ transactions: [{ ...transaction.transactions[0], token_transfers: [...transaction.transactions[0].token_transfers, { token_id: '0.0.999', account: '0.0.777', amount: 1 }, { token_id: '0.0.999', account: '0.0.123', amount: -1 }] }] }), null, 'multi-party transfers must not be attributed as a simple deposit');
});
test('M08-T02 requires a valid external payer allowlist for every configured tenant', () => {
  assert.throws(() => module.createHederaDepositVerifier({ network: 'testnet', mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com', tokenId: '0.0.999', tokenDecimals: 6, recipientsByTenant: { 'tenant-a': '0.0.456' } }), /external payer allowlists/i);
  assert.throws(() => setup(transaction, {}), /external payer accounts/i);
  assert.throws(() => setup(transaction, { 'tenant-a': [] }), /external payer accounts/i);
  assert.throws(() => setup(transaction, { 'tenant-a': ['0.0.456'] }), /external payer accounts/i);
});
test('M08-T01 wrong network, token, recipient, failed transaction, and invalid amount fail closed', async () => {
  const verifier = setup();
  assert.equal(await verifier.verify({ tenantId: 'tenant-a', network: 'mainnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], result: 'INVALID_SIGNATURE' }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: transaction.transactions[0].token_transfers.map((entry) => ({ ...entry, token_id: '0.0.998' })) }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: transaction.transactions[0].token_transfers.map((entry) => ({ ...entry, account: '0.0.789' })) }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
  assert.equal(await setup({ transactions: [{ ...transaction.transactions[0], token_transfers: [{ token_id: '0.0.999', account: '0.0.123', amount: -1250001 }, { token_id: '0.0.999', account: '0.0.456', amount: 1250001 }] }] }).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' }), null);
});

test('M08-T02 resolves payer from real Hedera Mirror Node transaction_id and HBAR fee transfers when payer_account_id is omitted', async () => {
  const realMirrorShape = {
    transactions: [{
      transaction_id: '0.0.123-1764000000-000000001',
      consensus_timestamp: '1764000000.000000001',
      result: 'SUCCESS',
      transfers: [
        { account: '0.0.802', amount: 2281403, is_approval: false },
        { account: '0.0.123', amount: -2281403, is_approval: false },
      ],
      token_transfers: [
        { token_id: '0.0.999', account: '0.0.123', amount: -1250000 },
        { token_id: '0.0.999', account: '0.0.456', amount: 1250000 },
      ],
    }],
  };
  const receipt = await setup(realMirrorShape).verify({ tenantId: 'tenant-a', network: 'testnet', transactionId: '0.0.123@1764000000.000000001' });
  assert.equal(receipt?.payerAccount, '0.0.123');
  assert.equal(receipt?.amountCents, 125);
});
