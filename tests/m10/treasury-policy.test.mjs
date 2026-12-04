import assert from 'node:assert/strict';
import test from 'node:test';
const treasury = await import('../../packages/policy/src/treasury.ts').catch(() => undefined);
function api() { assert.ok(treasury, 'restricted treasury policy must validate spend before any signer can act'); return treasury; }
test('M10-T01 operating authorization rejects unknown network, token, recipient, and overspend', () => {
  const request = { source: 'earned', network: 'base-sepolia', token: 'USDC', recipient: '0x1111111111111111111111111111111111111111', amountCents: 250, cumulativeCents: 250, budgetCents: 500, allowedNetworks: ['base-sepolia'], allowedTokens: ['USDC'], allowedRecipients: ['0x1111111111111111111111111111111111111111'], paymentId: 'invoice-1', seenPaymentIds: [] };
  assert.equal(api().authorizeOperatingSpend({ ...request, network: 'unknown' }).allowed, false);
  assert.equal(api().authorizeOperatingSpend({ ...request, token: 'TOKEN' }).allowed, false);
  assert.equal(api().authorizeOperatingSpend({ ...request, recipient: '0x2222222222222222222222222222222222222222' }).allowed, false);
  assert.equal(api().authorizeOperatingSpend({ ...request, cumulativeCents: 450 }).allowed, false);
});
test('M10-T02 expired quote and excess slippage fail before broadcast', () => {
  const quote = { issuedAt: 1000, expiresAt: 2000, expectedOutput: 10000n, minimumOutput: 9900n, now: 2001, maxSlippageBps: 50 };
  assert.equal(api().validateSwapQuote(quote).allowed, false);
  assert.equal(api().validateSwapQuote({ ...quote, now: 1500, minimumOutput: 9000n }).allowed, false);
  assert.equal(api().validateSwapQuote({ ...quote, now: 1500, minimumOutput: 9975n }).allowed, true);
});
test('M10-T03 duplicate payment IDs are denied and fallback capital stays outside earned revenue', () => {
  const request = { source: 'earned', network: 'base-sepolia', token: 'USDC', recipient: '0x1111111111111111111111111111111111111111', amountCents: 1, cumulativeCents: 1, budgetCents: 5, allowedNetworks: ['base-sepolia'], allowedTokens: ['USDC'], allowedRecipients: ['0x1111111111111111111111111111111111111111'], paymentId: 'invoice-1', seenPaymentIds: ['invoice-1'] };
  assert.equal(api().authorizeOperatingSpend(request).code, 'duplicate_payment');
  assert.deepEqual(api().classifyOperatingFunds({ source: 'prefunded-capital', amountMinor: 2500 }), { earnedRevenue: 0, operatingCapital: 2500 });
});
