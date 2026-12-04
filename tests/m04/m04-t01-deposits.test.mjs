import assert from 'node:assert/strict';
import test from 'node:test';
import { app, deposit, fixture, wallet } from './helpers.mjs';

test('M04-T01 duplicate verified receipt credits a customer exactly once', async () => {
  const actor=await fixture();
  const first=await deposit(actor,'m04-receipt-duplicate',1000);
  assert.equal(first.statusCode,201,first.body);
  const duplicate=await deposit(actor,'m04-receipt-duplicate',1000);
  assert.equal(duplicate.statusCode,200,duplicate.body);
  assert.equal(duplicate.json().deposit.id,first.json().deposit.id);
  const result=await wallet(actor);
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().wallet.depositedCents,1000);
  assert.equal(result.json().wallet.customerLiabilityCents,1000);
  assert.equal(result.json().wallet.earnedRevenueCents,0);

  const arbitrary=await app.inject({method:'POST',url:'/v1/deposits/verify',headers:actor.headers,payload:{network:'hedera-testnet',transactionId:'m04-receipt-arbitrary',amountCents:999999}});
  assert.equal(arbitrary.statusCode,400,arbitrary.body);
  const ordinaryUser=await fixture('developer');
  const denied=await app.inject({method:'POST',url:'/v1/deposits/verify',headers:ordinaryUser.headers,payload:{network:'hedera-testnet',transactionId:'m04-receipt-arbitrary'}});
  assert.equal(denied.statusCode,403,denied.body);
});

test('M08 verified deposit ledger records the receipt payer for external-payment audit', async () => {
  const actor=await fixture();
  const response=await deposit(actor,'m08-payer-audit',375);
  assert.equal(response.statusCode,201,response.body);
  assert.equal(response.json().deposit.payerAccount,'0.0.789');
});

test('M04-T01 live deposit endpoint fails closed when no provider verifier is configured', async () => {
  const { pool }=await import('./helpers.mjs');
  const { createApp }=await import('../../apps/api/src/app.ts');
  const actor=await fixture();
  const appWithoutVerifier=createApp({pool});
  const result=await appWithoutVerifier.inject({method:'POST',url:'/v1/deposits/verify',headers:actor.headers,payload:{network:'hedera-testnet',transactionId:'unverified'}});
  assert.equal(result.statusCode,503,result.body);
});
