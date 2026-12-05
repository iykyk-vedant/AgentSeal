import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../../apps/api/src/app.ts';
import { migrate } from '../../apps/api/src/migrate.ts';

const treasuryRoutesModule = await import('../../apps/api/src/billing/treasury-routes.ts').catch(() => undefined);
const uniswapModule = await import('../../packages/billing/src/uniswap.ts').catch(() => undefined);

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m04_test';
const parsedDb = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsedDb.hostname)) {
  throw new Error('M10 API tests require a loopback PostgreSQL database.');
}

const pool = new Pool({ connectionString: databaseUrl });

const TEST_PRIVATE_KEY = /** @type {`0x${string}`} */ (`0x${'22'.repeat(32)}`);
const EXPECTED_TEST_WALLET = '0x1563915e194D8CfBA1943570603F7606A3115508';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const WETH_BASE = '0x4200000000000000000000000000000000000006';
const ROUTER = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const PROVIDER = '0x9999999999999999999999999999999999999999';
const TX_HASH_A = `0x${'dd'.repeat(32)}`;
const TX_HASH_B = `0x${'ee'.repeat(32)}`;
const TEST_API_KEY = ['uni', 'api', 'key', '02'].join('-');

async function seedUser(role) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const rawToken = `m10-sess-${randomUUID()}`;
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  await pool.query('INSERT INTO agentseal.tenants(id, name) VALUES($1, $2)', [tenantId, `m10-${tenantId}`]);
  await pool.query('INSERT INTO agentseal.users(id, email, password_hash) VALUES($1, $2, $3)', [userId, `${userId}@example.test`, 'test-fixture-no-login']);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id, user_id) VALUES($1, $2)', [tenantId, userId]);
  await pool.query('INSERT INTO agentseal.membership_roles(tenant_id, user_id, role) VALUES($1, $2, $3)', [tenantId, userId, role]);
  await pool.query("INSERT INTO agentseal.sessions(token_hash, user_id, expires_at) VALUES($1, $2, now() + interval '1 hour')", [tokenHash, userId]);
  return { tenantId, userId, headers: { authorization: `Bearer ${rawToken}`, 'x-tenant-id': tenantId } };
}

test.before(async () => {
  await migrate(pool);
});

test.after(async () => {
  await pool.end();
});

test('M10 API enforces owner/operator authorization and fails closed when unconfigured', async () => {
  assert.ok(typeof treasuryRoutesModule?.registerTreasuryRoutes === 'function', 'apps/api/src/billing/treasury-routes.ts must export registerTreasuryRoutes');
  const app = createApp({ pool });
  await app.ready();

  try {
    const owner = await seedUser('owner');
    const developer = await seedUser('developer');
    const reviewer = await seedUser('reviewer');
    const auditor = await seedUser('auditor');

    const anon = await app.inject({ method: 'GET', url: '/v1/treasury/status' });
    assert.equal(anon.statusCode, 401);

    for (const actor of [developer, reviewer, auditor]) {
      const statusRes = await app.inject({ method: 'GET', url: '/v1/treasury/status', headers: actor.headers });
      assert.equal(statusRes.statusCode, 403, `status should deny ${actor.userId}`);
      const quoteRes = await app.inject({
        method: 'POST',
        url: '/v1/treasury/quote',
        headers: actor.headers,
        payload: { chainId: 8453, tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '1000', maxSlippageBps: 50 },
      });
      assert.equal(quoteRes.statusCode, 403);
      const swapRes = await app.inject({
        method: 'POST',
        url: '/v1/treasury/swap',
        headers: actor.headers,
        payload: { paymentId: 's1', chainId: 8453, network: 'base', tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '1000', amountCents: 100, source: 'earned', maxSlippageBps: 50 },
      });
      assert.equal(swapRes.statusCode, 403);
      const payRes = await app.inject({
        method: 'POST',
        url: '/v1/treasury/provider-pay',
        headers: actor.headers,
        payload: { invoiceId: 'i1', paymentId: 'p1', providerId: 'prov', network: 'base', chainId: 8453, token: USDC_BASE, recipient: PROVIDER, amountUnits: '1000', amountCents: 100, source: 'earned', resourceDescription: 'GPU' },
      });
      assert.equal(payRes.statusCode, 403);
    }

    const ownerStatus = await app.inject({ method: 'GET', url: '/v1/treasury/status', headers: owner.headers });
    assert.equal(ownerStatus.statusCode, 200);
    assert.equal(ownerStatus.json().configured, false);

    for (const req of [
      { method: 'GET', url: '/v1/treasury/reconciliation' },
      { method: 'POST', url: '/v1/treasury/quote', payload: { chainId: 8453, tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '1000', maxSlippageBps: 50 } },
      { method: 'POST', url: '/v1/treasury/swap', payload: { paymentId: 's1', chainId: 8453, network: 'base', tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '1000', amountCents: 100, source: 'earned', maxSlippageBps: 50 } },
      { method: 'POST', url: '/v1/treasury/provider-pay', payload: { invoiceId: 'i1', paymentId: 'p1', providerId: 'prov', network: 'base', chainId: 8453, token: USDC_BASE, recipient: PROVIDER, amountUnits: '1000', amountCents: 100, source: 'earned', resourceDescription: 'GPU' } },
    ]) {
      const res = await app.inject({ ...req, headers: owner.headers });
      assert.equal(res.statusCode, 503, `${req.url} must fail closed with 503 when unconfigured`);
      assert.equal(res.json().error.code, 'uniswap_treasury_unavailable');
    }
  } finally {
    await app.close();
  }
});

test('M10 API executes authorized quote, swap, provider-pay, capital top-up, and reconciliation for owner', async () => {
  assert.ok(treasuryRoutesModule && uniswapModule, 'treasury-routes.ts and uniswap.ts must exist');
  const { createUniswapTradingApiClient, createConstrainedEvmSigner, createUniswapTreasuryService } = uniswapModule;

  let wethBal = 50_000_000_000_000_000n;
  let usdcBal = 10_000_000n;
  let sendTransactionCalls = 0;
  const policy = {
    allowedChainIds: [8453],
    allowedNetworks: ['base'],
    allowedTokens: [USDC_BASE, WETH_BASE],
    allowedRecipients: [EXPECTED_TEST_WALLET, PROVIDER],
    allowedContracts: [ROUTER, USDC_BASE],
    budgetCents: 1000,
    maxTxValueWei: 100_000_000_000_000_000n,
    maxSlippageBps: 50,
    maxQuoteAgeSeconds: 300,
  };

  const signer = createConstrainedEvmSigner({
    privateKey: TEST_PRIVATE_KEY,
    chainId: 8453,
    network: 'base',
    policy,
    rpcClient: {
      async getBalance(token) { return token.toLowerCase() === USDC_BASE.toLowerCase() ? usdcBal : wethBal; },
      async getAllowance() { return 100_000_000_000_000_000n; },
      async sendTransaction(tx) {
        sendTransactionCalls += 1;
        if (tx.to.toLowerCase() === ROUTER.toLowerCase()) {
          wethBal -= 10_000_000_000_000_000n;
          usdcBal += 20_000_000n;
          return TX_HASH_A;
        }
        usdcBal -= 3_000_000n;
        return TX_HASH_B;
      },
      async waitForReceipt(hash) {
        return { transactionHash: hash, blockNumber: 55n, status: 'success', gasUsed: 50_000n, effectiveGasPrice: 1_000_000n };
      },
    },
  });

  const tradingClient = createUniswapTradingApiClient({
    apiKey: TEST_API_KEY,
    fetcher: async (url) => {
      if (String(url).endsWith('/quote')) {
        return new Response(JSON.stringify({
          routing: 'CLASSIC',
          quote: {
            quoteId: 'q-api-1',
            issuedAt: 995,
            expiresAt: 1100,
            input: { token: WETH_BASE, amount: '10000000000000000' },
            output: { token: USDC_BASE, amount: '20000000', recipient: EXPECTED_TEST_WALLET },
            slippage: 0.25,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/check_approval')) {
        return new Response(JSON.stringify({ approval: null, cancel: null }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        swap: { to: ROUTER, data: '0xdeadbeef', value: '0', chainId: 8453 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const service = createUniswapTreasuryService({
    tradingClient,
    signer,
    policy,
    providerVerifier: {
      async verifyDelivery({ invoiceId, txHash }) {
        return { delivered: true, resourceRef: 'test-resource-' + invoiceId, verifiedAt: new Date().toISOString(), txHash };
      },
    },
    now: () => 1000,
  });

  const app = createApp({ pool, uniswapTreasury: service });
  await app.ready();

  try {
    const owner = await seedUser('owner');

    const capRes = await app.inject({
      method: 'POST',
      url: '/v1/treasury/capital',
      headers: owner.headers,
      payload: { capitalId: 'cap-api-1', network: 'base', asset: 'WETH', amountCents: 1500 },
    });
    assert.equal(capRes.statusCode, 201, capRes.body);

    const allocationRes = await app.inject({ method: 'POST', url: '/v1/treasury/allocations', headers: owner.headers, payload: { allocationId: 'earned-api-1', network: 'base', asset: 'USDC', amountCents: 400 } });
    assert.equal(allocationRes.statusCode, 201, allocationRes.body);

    const bridgeRes = await app.inject({ method: 'POST', url: '/v1/treasury/bridges', headers: owner.headers, payload: { bridgeId: 'bridge-api-1', sourceNetwork: 'base', destinationNetwork: 'arbitrum', asset: 'USDC', destinationAddress: PROVIDER, expectedAmountCents: 250 } });
    assert.equal(bridgeRes.statusCode, 201, bridgeRes.body);

    const quoteRes = await app.inject({
      method: 'POST',
      url: '/v1/treasury/quote',
      headers: owner.headers,
      payload: { chainId: 8453, tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '10000000000000000', maxSlippageBps: 50 },
    });
    assert.equal(quoteRes.statusCode, 200, quoteRes.body);
    assert.equal(quoteRes.json().quote.routing, 'CLASSIC');

    const swapRes = await app.inject({
      method: 'POST',
      url: '/v1/treasury/swap',
      headers: owner.headers,
      payload: { paymentId: 'api-swap-1', chainId: 8453, network: 'base', tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '10000000000000000', amountCents: 200, source: 'prefunded-capital', maxSlippageBps: 50 },
    });
    assert.equal(swapRes.statusCode, 200, swapRes.body);
    assert.equal(swapRes.json().swap.swapTxHash, TX_HASH_A);

    const dupSwapRes = await app.inject({
      method: 'POST',
      url: '/v1/treasury/swap',
      headers: owner.headers,
      payload: { paymentId: 'api-swap-1', chainId: 8453, network: 'base', tokenIn: WETH_BASE, tokenOut: USDC_BASE, amountIn: '10000000000000000', amountCents: 200, source: 'prefunded-capital', maxSlippageBps: 50 },
    });
    assert.equal(dupSwapRes.statusCode, 409, dupSwapRes.body);
    assert.equal(dupSwapRes.json().error.code, 'duplicate_treasury_operation');

    const payRes = await app.inject({
      method: 'POST',
      url: '/v1/treasury/provider-pay',
      headers: owner.headers,
      payload: { invoiceId: 'inv-api-1', paymentId: 'api-pay-1', providerId: 'prov-1', network: 'base', chainId: 8453, token: USDC_BASE, recipient: PROVIDER, amountUnits: '3000000', amountCents: 300, source: 'prefunded-capital', resourceDescription: 'Provider compute' },
    });
    assert.equal(payRes.statusCode, 200, payRes.body);
    assert.equal(payRes.json().payment.txHash, TX_HASH_B);

    const reconRes = await app.inject({ method: 'GET', url: '/v1/treasury/reconciliation', headers: owner.headers });
    assert.equal(reconRes.statusCode, 200, reconRes.body);
    assert.equal(reconRes.json().reconciliation.earnedRevenueCents, 400);
    assert.equal(reconRes.json().reconciliation.prefundedWorkingCapitalCents, 1500);
    assert.equal(reconRes.json().reconciliation.providerExpensesCents, 300);

    const historyRes = await app.inject({ method: 'GET', url: '/v1/treasury/history', headers: owner.headers });
    assert.equal(historyRes.statusCode, 200, historyRes.body);
    assert.equal(historyRes.json().history.swaps.length, 1);
    assert.equal(historyRes.json().history.providerPayments.length, 1);
    assert.equal(historyRes.json().history.capital.length, 1);
    assert.equal(historyRes.json().history.earnedAllocations.length, 1);
    assert.equal(historyRes.json().history.bridges.length, 1);

    const restartService = createUniswapTreasuryService({
      tradingClient, signer, policy,
      providerVerifier: { async verifyDelivery({ invoiceId, txHash }) { return { delivered: true, resourceRef: `test-resource-${invoiceId}`, verifiedAt: new Date().toISOString(), txHash }; } },
      now: () => 1000,
    });
    const restartedApp = createApp({ pool, uniswapTreasury: restartService });
    await restartedApp.ready();
    try {
      const persistedHistory = await restartedApp.inject({ method: 'GET', url: '/v1/treasury/history', headers: owner.headers });
      assert.equal(persistedHistory.statusCode, 200);
      assert.equal(persistedHistory.json().history.bridges[0].bridge_id, 'bridge-api-1');
      const duplicateBridge = await restartedApp.inject({ method: 'POST', url: '/v1/treasury/bridges', headers: owner.headers, payload: { bridgeId: 'bridge-api-1', sourceNetwork: 'base', destinationNetwork: 'arbitrum', asset: 'USDC', destinationAddress: PROVIDER, expectedAmountCents: 250 } });
      assert.equal(duplicateBridge.statusCode, 409, duplicateBridge.body);
      const restartDuplicate = await restartedApp.inject({
        method: 'POST', url: '/v1/treasury/provider-pay', headers: owner.headers,
        payload: { invoiceId: 'inv-api-1', paymentId: 'api-pay-1', providerId: 'prov-1', network: 'base', chainId: 8453, token: USDC_BASE, recipient: PROVIDER, amountUnits: '3000000', amountCents: 300, source: 'prefunded-capital', resourceDescription: 'Provider compute' },
      });
      assert.equal(restartDuplicate.statusCode, 409, restartDuplicate.body);
      assert.equal(restartDuplicate.json().error.code, 'duplicate_treasury_operation');
      assert.equal(sendTransactionCalls, 2, 'database idempotency must stop a second process before the signer sends');
    } finally {
      await restartedApp.close();
    }
  } finally {
    await app.close();
  }
});
