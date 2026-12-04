import assert from 'node:assert/strict';
import test from 'node:test';

const implementation = await import('../../services/recorder/src/economics.ts').catch(() => undefined);
const expense = {
  expenseId: '7d2fa367-c490-4fa7-98ab-d1e34a035bc1',
  network: 'hedera-testnet',
  asset: 'HBAR',
  transactionId: '0.0.51234@1764000000.000000001',
  amountAtomic: '50000000',
  feeTinybars: '12345',
  source: 'earned',
  providerDeliveryReceiptDigest: 'a'.repeat(64),
};

test('M08 financial commitment is deterministic, verifiable, and hides invoice details', () => {
  assert.ok(implementation, 'M08 requires a financial expense commitment contract');
  const first = implementation.createFinancialHcsCommitment(expense);
  const second = implementation.createFinancialHcsCommitment({ ...expense });
  assert.deepEqual(first, second);
  assert.match(first.digest, /^[a-f0-9]{64}$/);
  assert.equal(implementation.verifyFinancialHcsCommitment(expense, first.message), true);
  assert.deepEqual(JSON.parse(first.message), { expenseId: expense.expenseId, digest: first.digest });
  for (const privateValue of [expense.transactionId, expense.amountAtomic, expense.feeTinybars, expense.providerDeliveryReceiptDigest]) {
    assert.equal(first.message.includes(privateValue), false);
  }
});

test('M08 financial commitment verification rejects altered expense records', () => {
  assert.ok(implementation, 'M08 requires a financial expense commitment contract');
  const commitment = implementation.createFinancialHcsCommitment(expense);
  for (const altered of [
    { ...expense, transactionId: '0.0.51234@1764000001.000000001' },
    { ...expense, amountAtomic: '50000001' },
    { ...expense, feeTinybars: '12346' },
    { ...expense, source: 'prefunded-capital' },
    { ...expense, providerDeliveryReceiptDigest: 'b'.repeat(64) },
  ]) assert.equal(implementation.verifyFinancialHcsCommitment(altered, commitment.message), false);
});

test('M08 financial commitment rejects invalid amounts and source classifications', () => {
  assert.ok(implementation, 'M08 requires a financial expense commitment contract');
  for (const amountAtomic of ['0', '-1', '1.5', '01', 'NaN', '9223372036854775808']) {
    assert.throws(() => implementation.createFinancialHcsCommitment({ ...expense, amountAtomic }), /expense|amount/i);
  }
  for (const feeTinybars of ['-1', '1.5', '01', 'NaN', '9223372036854775808']) {
    assert.throws(() => implementation.createFinancialHcsCommitment({ ...expense, feeTinybars }), /expense|fee/i);
  }
  assert.throws(() => implementation.createFinancialHcsCommitment({ ...expense, source: 'customer-liability' }), /expense|source/i);
});

test('M08 financial commitment verification rejects digest mismatch and malformed public messages', () => {
  assert.ok(implementation, 'M08 requires a financial expense commitment contract');
  const commitment = implementation.createFinancialHcsCommitment(expense);
  const message = JSON.parse(commitment.message);
  assert.equal(implementation.verifyFinancialHcsCommitment(expense, JSON.stringify({ ...message, digest: '0'.repeat(64) })), false);
  assert.equal(implementation.verifyFinancialHcsCommitment(expense, '{broken'), false);
  assert.equal(implementation.verifyFinancialHcsCommitment(expense, JSON.stringify({ ...message, amountAtomic: expense.amountAtomic })), false);
  assert.equal(implementation.verifyFinancialHcsCommitment(expense, JSON.stringify({ digest: commitment.digest })), false);
});
