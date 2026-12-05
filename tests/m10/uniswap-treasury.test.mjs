import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';

const policy = await import('../../packages/policy/src/treasury.ts');
const uniswapModule = await import('../../packages/billing/src/uniswap.ts').catch(() => undefined);

const TEST_PRIVATE_KEY = /** @type {`0x${string}`} */ (`0x${'11'.repeat(32)}`);
const EXPECTED_TEST_WALLET = '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const WETH_BASE = '0x4200000000000000000000000000000000000006';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const ROUTER = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const PROVIDER = '0x9999999999999999999999999999999999999999';
const UNAUTHORIZED = '0x2222222222222222222222222222222222222222';
const TX_HASH_1 = `0x${'aa'.repeat(32)}`;
const TX_HASH_2 = `0x${'bb'.repeat(32)}`;
const TX_HASH_3 = `0x${'cc'.repeat(32)}`;
const TEST_API_KEY = ['uni', 'test', 'key', '01'].join('-');

function uniswap() {
  assert.ok(uniswapModule, 'packages/billing/src/uniswap.ts must exist for M10 Uniswap operating wallet');
  return uniswapModule;
}

function makeBasePolicy() {
  return {
    allowedChainIds: [8453],
    allowedNetworks: ['base'],
    allowedTokens: [USDC_BASE, WETH_BASE],
    allowedRecipients: [EXPECTED_TEST_WALLET, PROVIDER],
    allowedContracts: [PERMIT2, ROUTER, USDC_BASE],
    budgetCents: 1000,
    maxTxValueWei: 500_000_000_000_000_000n,
    maxSlippageBps: 50,
  };
}

test('M10-T01/T06/T07 policy helpers enforce swap execution bounds, bridge isolation, and capital separation', () => {
  assert.equal(typeof policy.authorizeSwapExecution, 'function', 'authorizeSwapExecution must be exported');
  assert.equal(typeof policy.authorizeBridgeCredit, 'function', 'authorizeBridgeCredit must be exported');
  assert.equal(typeof policy.summarizeOperatingLedger, 'function', 'summarizeOperatingLedger must be exported');

  const valid = policy.authorizeSwapExecution({
    chainId: 8453,
    allowedChainIds: [8453],
    tokenIn: WETH_BASE,
    tokenOut: USDC_BASE,
    allowedTokens: [USDC_BASE, WETH_BASE],
    amountIn: 10_000_000_000_000_000n,
    balance: 20_000_000_000_000_000n,
    allowance: 0n,
    requiresApproval: true,
    recipient: EXPECTED_TEST_WALLET,
    allowedRecipients: [EXPECTED_TEST_WALLET, PROVIDER],
    targetContract: ROUTER,
    allowedContracts: [ROUTER],
    issuedAt: 1000,
    expiresAt: 2000,
    now: 1500,
    expectedOutput: 25_000_000n,
    minimumOutput: 24_900_000n,
    maxSlippageBps: 50,
    source: 'earned',
    amountCents: 250,
    cumulativeCents: 0,
    budgetCents: 1000,
    paymentId: 'swap-1',
    seenPaymentIds: [],
    network: 'base',
    allowedNetworks: ['base'],
  });
  assert.deepEqual(valid, { allowed: true });

  const unapprovedContract = policy.authorizeSwapExecution({
    chainId: 8453,
    allowedChainIds: [8453],
    tokenIn: WETH_BASE,
    tokenOut: USDC_BASE,
    allowedTokens: [USDC_BASE, WETH_BASE],
    amountIn: 10n,
    balance: 20n,
    allowance: 20n,
    requiresApproval: false,
    recipient: EXPECTED_TEST_WALLET,
    allowedRecipients: [EXPECTED_TEST_WALLET],
    targetContract: UNAUTHORIZED,
    allowedContracts: [ROUTER],
    issuedAt: 1000,
    expiresAt: 2000,
    now: 1500,
    expectedOutput: 1000n,
    minimumOutput: 999n,
    maxSlippageBps: 50,
    source: 'earned',
    amountCents: 100,
    cumulativeCents: 0,
    budgetCents: 1000,
    paymentId: 'swap-2',
    seenPaymentIds: [],
    network: 'base',
    allowedNetworks: ['base'],
  });
  assert.equal(unapprovedContract.allowed, false);
  assert.equal(unapprovedContract.code, 'contract_not_allowed');

  assert.equal(
    policy.authorizeBridgeCredit({
      status: 'PENDING',
      expectedRecipient: EXPECTED_TEST_WALLET,
      actualRecipient: EXPECTED_TEST_WALLET,
      expectedAsset: 'USDC',
      actualAsset: 'USDC',
      expectedAmountCents: 500,
      actualAmountCents: 500,
      txHash: TX_HASH_1,
    }).allowed,
    false,
  );
  assert.equal(
    policy.authorizeBridgeCredit({
      status: 'FAILED',
      expectedRecipient: EXPECTED_TEST_WALLET,
      actualRecipient: EXPECTED_TEST_WALLET,
      expectedAsset: 'USDC',
      actualAsset: 'USDC',
      expectedAmountCents: 500,
      actualAmountCents: 500,
      txHash: TX_HASH_1,
    }).allowed,
    false,
  );
  assert.deepEqual(
    policy.authorizeBridgeCredit({
      status: 'CONFIRMED',
      expectedRecipient: EXPECTED_TEST_WALLET,
      actualRecipient: EXPECTED_TEST_WALLET,
      expectedAsset: 'USDC',
      actualAsset: 'USDC',
      expectedAmountCents: 500,
      actualAmountCents: 500,
      txHash: TX_HASH_1,
    }),
    { allowed: true },
  );

  const summary = policy.summarizeOperatingLedger([
    { source: 'earned', kind: 'allocation', amountCents: 600 },
    { source: 'prefunded-capital', kind: 'capital_topup', amountCents: 2500 },
    { source: 'prefunded-capital', kind: 'swap', amountCents: 500, feeCents: 12 },
    { source: 'prefunded-capital', kind: 'provider_payment', amountCents: 450, feeCents: 5 },
  ]);
  assert.equal(summary.earnedRevenueCents, 600);
  assert.equal(summary.prefundedWorkingCapitalCents, 2500);
  assert.equal(summary.swapPrincipalCents, 500);
  assert.equal(summary.providerExpensesCents, 450);
  assert.equal(summary.feesCents, 17);
});

test('M10-T04 Trading API client enforces HTTPS, x-api-key header, and fails closed without leaking API key', async () => {
  const { createUniswapTradingApiClient } = uniswap();

  assert.throws(
    () => createUniswapTradingApiClient({ apiKey: TEST_API_KEY, baseUrl: 'http://trade-api.gateway.uniswap.org/v1' }),
    /HTTPS/i,
  );

  const requests = [];
  const client = createUniswapTradingApiClient({
    apiKey: TEST_API_KEY,
    fetcher: async (url, init) => {
      requests.push({ url: String(url), headers: init?.headers, body: JSON.parse(String(init?.body ?? '{}')) });
      if (String(url).endsWith('/quote')) {
        return new Response(JSON.stringify({
          routing: 'CLASSIC',
          quote: {
            quoteId: 'q-123',
            input: { token: WETH_BASE, amount: '10000000000000000' },
            output: { token: USDC_BASE, amount: '25000000', recipient: EXPECTED_TEST_WALLET },
            slippage: 0.5,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/check_approval')) {
        return new Response(JSON.stringify({
          approval: null,
          cancel: null,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        swap: { to: ROUTER, data: '0x1234', value: '0', chainId: 8453 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const quote = await client.getQuote({
    tokenIn: WETH_BASE,
    tokenOut: USDC_BASE,
    tokenInChainId: 8453,
    tokenOutChainId: 8453,
    type: 'EXACT_INPUT',
    amount: '10000000000000000',
    swapper: EXPECTED_TEST_WALLET,
    slippageTolerance: 0.5,
  });
  assert.equal(quote.routing, 'CLASSIC');
  assert.equal(requests[0].url, 'https://trade-api.gateway.uniswap.org/v1/quote');
  assert.equal(requests[0].headers['x-api-key'], TEST_API_KEY);
  assert.ok(!requests[0].url.includes(TEST_API_KEY));

  const approval = await client.checkApproval({
    walletAddress: EXPECTED_TEST_WALLET,
    token: WETH_BASE,
    chainId: 8453,
    amount: '10000000000000000',
  });
  assert.equal(approval.approval, null);
  assert.equal(requests[1].url, 'https://trade-api.gateway.uniswap.org/v1/check_approval');

  const swap = await client.createSwap({ quote: quote.raw });
  assert.equal(swap.swap.to, ROUTER);
  assert.equal(requests[2].url, 'https://trade-api.gateway.uniswap.org/v1/swap');

  const failingClient = createUniswapTradingApiClient({
    apiKey: TEST_API_KEY,
    fetcher: async () => new Response(`Upstream error for ${TEST_API_KEY}`, { status: 502 }),
  });
  await assert.rejects(
    () => failingClient.getQuote({
      tokenIn: WETH_BASE,
      tokenOut: USDC_BASE,
      tokenInChainId: 8453,
      tokenOutChainId: 8453,
      type: 'EXACT_INPUT',
      amount: '1000',
      swapper: EXPECTED_TEST_WALLET,
      slippageTolerance: 0.5,
    }),
    (err) => !String(err.message).includes(TEST_API_KEY),
  );
});

test('M10-T01/T08 constrained signer never exposes private key and blocks unauthorized tx before broadcast', async () => {
  const { createConstrainedEvmSigner } = uniswap();
  let broadcastCalls = 0;

  const signer = createConstrainedEvmSigner({
    privateKey: TEST_PRIVATE_KEY,
    chainId: 8453,
    network: 'base',
    policy: makeBasePolicy(),
    rpcClient: {
      async getBalance() { return 1_000_000_000_000_000_000n; },
      async getAllowance() { return 0n; },
      async sendTransaction() {
        broadcastCalls += 1;
        return TX_HASH_1;
      },
      async waitForReceipt(hash) {
        return { transactionHash: hash, blockNumber: 123n, status: 'success', gasUsed: 21000n, effectiveGasPrice: 1_000_000n };
      },
    },
  });

  assert.equal(signer.address, EXPECTED_TEST_WALLET);
  assert.ok(!JSON.stringify(signer).includes(TEST_PRIVATE_KEY.slice(2)));
  assert.ok(!inspect(signer).includes(TEST_PRIVATE_KEY.slice(2)));
  assert.ok(!Object.values(signer).some((v) => String(v).includes(TEST_PRIVATE_KEY.slice(2))));

  await assert.rejects(
    () => signer.sendConstrainedTransaction({
      to: UNAUTHORIZED,
      data: '0x',
      value: 100n,
      chainId: 8453,
      network: 'base',
      token: USDC_BASE,
      recipient: UNAUTHORIZED,
      amountCents: 100,
      paymentId: 'pay-unauth-1',
      source: 'earned',
    }),
    (err) => err.code === 'recipient_not_allowed' && !String(err.message).includes(TEST_PRIVATE_KEY.slice(2)),
  );
  assert.equal(broadcastCalls, 0, 'unauthorized recipient must be blocked before broadcast');

  await assert.rejects(
    () => signer.sendConstrainedTransaction({
      to: ROUTER,
      data: '0x1234',
      value: 1_000_000_000_000_000_000n,
      chainId: 8453,
      network: 'base',
      token: WETH_BASE,
      recipient: EXPECTED_TEST_WALLET,
      amountCents: 100,
      paymentId: 'pay-overwei-1',
      source: 'earned',
    }),
    (err) => err.code === 'tx_value_exceeded',
  );
  assert.equal(broadcastCalls, 0, 'excessive tx value must be blocked before broadcast');
});

test('M10-T02/T03/T04/T05 full operating swap, duplicate rejection, provider payment, and bridge/capital reconciliation', async () => {
  const { createUniswapTradingApiClient, createConstrainedEvmSigner, createUniswapTreasuryService } = uniswap();

  let nowSec = 1000;
  let usdcBalance = 500_000n;
  let wethBalance = 50_000_000_000_000_000n;
  let wethAllowance = 0n;
  const broadcasted = [];

  const signer = createConstrainedEvmSigner({
    privateKey: TEST_PRIVATE_KEY,
    chainId: 8453,
    network: 'base',
    policy: makeBasePolicy(),
    rpcClient: {
      async getBalance(tokenAddress) {
        return tokenAddress.toLowerCase() === USDC_BASE.toLowerCase() ? usdcBalance : wethBalance;
      },
      async getAllowance() { return wethAllowance; },
      async sendTransaction(tx) {
        broadcasted.push(tx);
        if (tx.to.toLowerCase() === WETH_BASE.toLowerCase()) {
          wethAllowance = 100_000_000_000_000_000n;
          return TX_HASH_1;
        }
        if (tx.to.toLowerCase() === ROUTER.toLowerCase()) {
          wethBalance -= 10_000_000_000_000_000n;
          usdcBalance += 25_000_000n;
          return TX_HASH_2;
        }
        if (tx.to.toLowerCase() === USDC_BASE.toLowerCase()) {
          usdcBalance -= 5_000_000n;
          return TX_HASH_3;
        }
        throw new Error('Unexpected target in mock RPC');
      },
      async waitForReceipt(hash) {
        return { transactionHash: hash, blockNumber: 900n, status: 'success', gasUsed: 110_000n, effectiveGasPrice: 1_000_000n };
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
            quoteId: 'q-op-1',
            issuedAt: 990,
            expiresAt: 1100,
            input: { token: WETH_BASE, amount: '10000000000000000' },
            output: { token: USDC_BASE, amount: '25000000', recipient: EXPECTED_TEST_WALLET },
            slippage: 0.25,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/check_approval')) {
        return new Response(JSON.stringify({
          approval: wethAllowance === 0n ? { to: WETH_BASE, data: '0x095ea7b3', value: '0', chainId: 8453 } : null,
          cancel: null,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        swap: { to: ROUTER, data: '0xabcdef01', value: '0', chainId: 8453 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const deliveries = [];
  const service = createUniswapTreasuryService({
    tradingClient,
    signer,
    policy: {
      ...makeBasePolicy(),
      maxQuoteAgeSeconds: 300,
    },
    providerVerifier: {
      async verifyDelivery({ invoiceId, txHash }) {
        deliveries.push({ invoiceId, txHash });
        return { delivered: true, resourceRef: `res-${invoiceId}`, verifiedAt: '2026-12-05T00:00:00.000Z' };
      },
    },
    now: () => nowSec,
  });

  service.recordPrefundedWorkingCapital({ capitalId: 'cap-1', network: 'base', asset: 'WETH', amountCents: 2000, txHash: TX_HASH_1 });
  service.recordEarnedAllocation({ allocationId: 'alloc-1', network: 'base', asset: 'WETH', amountCents: 400 });

  nowSec = 1200;
  await assert.rejects(
    () => service.executeSwap({
      paymentId: 'swap-expired',
      chainId: 8453,
      network: 'base',
      tokenIn: WETH_BASE,
      tokenOut: USDC_BASE,
      amountIn: '10000000000000000',
      amountCents: 250,
      source: 'prefunded-capital',
      maxSlippageBps: 50,
    }),
    (err) => err.code === 'quote_expired_or_invalid',
  );
  assert.equal(broadcasted.length, 0);

  nowSec = 1010;
  const swapResult = await service.executeSwap({
    paymentId: 'swap-valid-1',
    chainId: 8453,
    network: 'base',
    tokenIn: WETH_BASE,
    tokenOut: USDC_BASE,
    amountIn: '10000000000000000',
    amountCents: 250,
    source: 'prefunded-capital',
    maxSlippageBps: 50,
  });
  assert.equal(swapResult.status, 'confirmed');
  assert.equal(swapResult.approvalTxHash, TX_HASH_1);
  assert.equal(swapResult.swapTxHash, TX_HASH_2);
  assert.equal(swapResult.outputDelta, 25_000_000n);
  assert.equal(broadcasted.length, 2);

  await assert.rejects(
    () => service.executeSwap({
      paymentId: 'swap-valid-1',
      chainId: 8453,
      network: 'base',
      tokenIn: WETH_BASE,
      tokenOut: USDC_BASE,
      amountIn: '10000000000000000',
      amountCents: 250,
      source: 'prefunded-capital',
      maxSlippageBps: 50,
    }),
    (err) => err.code === 'duplicate_payment',
  );
  assert.equal(broadcasted.length, 2);

  const payResult = await service.payProviderInvoice({
    invoiceId: 'inv-compute-1',
    paymentId: 'pay-prov-1',
    providerId: 'inference-provider-a',
    network: 'base',
    chainId: 8453,
    token: USDC_BASE,
    recipient: PROVIDER,
    amountUnits: '5000000',
    amountCents: 500,
    source: 'prefunded-capital',
    resourceDescription: 'Observer GPU inference batch #1',
  });
  assert.equal(payResult.txHash, TX_HASH_3);
  assert.equal(payResult.delivery.delivered, true);
  assert.equal(deliveries.length, 1);

  await assert.rejects(
    () => service.payProviderInvoice({
      invoiceId: 'inv-compute-1',
      paymentId: 'pay-prov-1',
      providerId: 'inference-provider-a',
      network: 'base',
      chainId: 8453,
      token: USDC_BASE,
      recipient: PROVIDER,
      amountUnits: '5000000',
      amountCents: 500,
      source: 'prefunded-capital',
      resourceDescription: 'Observer GPU inference batch #1',
    }),
    (err) => err.code === 'duplicate_payment',
  );

  const pendingBridge = service.recordBridgeTransfer({
    bridgeId: 'bridge-1',
    sourceNetwork: 'hedera-testnet',
    destinationNetwork: 'base',
    asset: 'USDC',
    destinationAddress: EXPECTED_TEST_WALLET,
    expectedAmountCents: 700,
  });
  assert.equal(pendingBridge.destinationCreditedCents, 0);
  const failedBridge = service.reconcileBridgeTransfer({
    bridgeId: 'bridge-1',
    status: 'FAILED',
    actualRecipient: EXPECTED_TEST_WALLET,
    actualAsset: 'USDC',
    actualAmountCents: 0,
  });
  assert.equal(failedBridge.destinationCreditedCents, 0);

  const recon = service.getReconciliation();
  assert.equal(recon.earnedRevenueCents, 400);
  assert.equal(recon.prefundedWorkingCapitalCents, 2000);
  assert.equal(recon.customerLiabilitiesCents, 0);
  assert.equal(recon.providerExpensesCents, 500);
  assert.equal(recon.bridgePendingCents, 0);
  assert.equal(recon.bridgeFailedCents, 700);
  assert.equal(recon.bridgeConfirmedCents, 0);
  assert.equal(recon.swapsCount, 1);

  // Confirmed bridge with exact matching receipt credits destination
  service.recordBridgeTransfer({
    bridgeId: 'bridge-2',
    sourceNetwork: 'hedera-testnet',
    destinationNetwork: 'base',
    asset: 'USDC',
    destinationAddress: EXPECTED_TEST_WALLET,
    expectedAmountCents: 350,
  });
  const confirmedBridge = service.reconcileBridgeTransfer({
    bridgeId: 'bridge-2',
    status: 'CONFIRMED',
    actualRecipient: EXPECTED_TEST_WALLET,
    actualAsset: 'USDC',
    actualAmountCents: 350,
    txHash: TX_HASH_3,
  });
  assert.equal(confirmedBridge.destinationCreditedCents, 350);
  assert.equal(service.getReconciliation().bridgeConfirmedCents, 350);
});

test('M10-T02/T04 excess slippage, insufficient balance, and reverted receipt fail closed', async () => {
  const { createUniswapTradingApiClient, createConstrainedEvmSigner, createUniswapTreasuryService } = uniswap();

  const signer = createConstrainedEvmSigner({
    privateKey: TEST_PRIVATE_KEY,
    chainId: 8453,
    network: 'base',
    policy: makeBasePolicy(),
    rpcClient: {
      async getBalance() { return 5_000n; },
      async getAllowance() { return 5_000n; },
      async sendTransaction() { return TX_HASH_1; },
      async waitForReceipt(hash) {
        return { transactionHash: hash, blockNumber: 1n, status: 'reverted', gasUsed: 21_000n, effectiveGasPrice: 1_000n };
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
            quoteId: 'q-bad-1',
            issuedAt: 990,
            expiresAt: 1100,
            input: { token: WETH_BASE, amount: '4000' },
            output: { token: USDC_BASE, amount: '10000', recipient: EXPECTED_TEST_WALLET },
            slippage: 5, // 5% = 500 bps > 50 bps cap
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/check_approval')) {
        return new Response(JSON.stringify({ approval: null, cancel: null }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        swap: { to: ROUTER, data: '0x1234', value: '0', chainId: 8453 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const service = createUniswapTreasuryService({
    tradingClient,
    signer,
    policy: { ...makeBasePolicy(), maxQuoteAgeSeconds: 300 },
    now: () => 1000,
  });

  await assert.rejects(
    () => service.executeSwap({
      paymentId: 'swap-slip-1',
      chainId: 8453,
      network: 'base',
      tokenIn: WETH_BASE,
      tokenOut: USDC_BASE,
      amountIn: '4000',
      amountCents: 100,
      source: 'earned',
      maxSlippageBps: 50,
    }),
    (err) => err.code === 'slippage_exceeded',
  );

  await assert.rejects(
    () => service.executeSwap({
      paymentId: 'swap-bal-1',
      chainId: 8453,
      network: 'base',
      tokenIn: WETH_BASE,
      tokenOut: USDC_BASE,
      amountIn: '10000',
      amountCents: 100,
      source: 'earned',
      maxSlippageBps: 50,
    }),
    (err) => err.code === 'insufficient_balance',
  );

  await assert.rejects(
    () => signer.sendConstrainedTransaction({
      to: PROVIDER,
      data: '0x',
      value: 100n,
      chainId: 8453,
      network: 'base',
      token: USDC_BASE,
      recipient: PROVIDER,
      amountCents: 100,
      paymentId: 'pay-revert-1',
      source: 'earned',
    }),
    (err) => err.code === 'transaction_reverted',
  );
});

test('M10-T05 provider payment fails closed before broadcast without a delivery verifier', async () => {
  const { createUniswapTreasuryService } = uniswap();
  let sent = false;
  const service = createUniswapTreasuryService({
    tradingClient: {},
    signer: {
      address: EXPECTED_TEST_WALLET,
      chainId: 8453,
      network: 'base',
      async getBalance() { return 1_000_000n; },
      async getAllowance() { return 0n; },
      async sendConstrainedTransaction() { sent = true; return { txHash: TX_HASH_1, blockNumber: 1n, feeCents: 0 }; },
      async getNativeBalance() { return 1_000_000_000_000_000_000n; },
    },
    policy: makeBasePolicy(),
  });
  await assert.rejects(() => service.payProviderInvoice({
    invoiceId: 'invoice-no-verifier', paymentId: 'payment-no-verifier', providerId: 'provider',
    network: 'base', chainId: 8453, token: USDC_BASE, recipient: PROVIDER,
    amountUnits: '5000', amountCents: 5, source: 'earned', resourceDescription: 'resource test',
  }), (err) => err.code === 'provider_delivery_verifier_required');
  assert.equal(sent, false);
});

test('M10-T05 environment provider verifier requires HTTPS and an exact signed-in-request receipt match', async () => {
  assert.equal(typeof uniswapModule?.createProviderDeliveryVerifierFromEnvironment, 'function');
  assert.equal(uniswapModule.createProviderDeliveryVerifierFromEnvironment({}), undefined);
  assert.throws(
    () => uniswapModule.createProviderDeliveryVerifierFromEnvironment({ UNISWAP_PROVIDER_DELIVERY_VERIFY_URL: 'http://provider.example.test/verify', UNISWAP_PROVIDER_DELIVERY_VERIFY_TOKEN: 'fake-token' }),
    /HTTPS/,
  );
  const input = { invoiceId: 'invoice-1', providerId: 'provider-1', txHash: TX_HASH_1, recipient: PROVIDER, token: USDC_BASE, amountUnits: '1234' };
  let authHeader = '';
  const verifier = uniswapModule.createProviderDeliveryVerifierFromEnvironment(
    { UNISWAP_PROVIDER_DELIVERY_VERIFY_URL: 'https://provider.example.test/verify', UNISWAP_PROVIDER_DELIVERY_VERIFY_TOKEN: 'never-print-this-token' },
    async (_url, init) => {
      authHeader = new Headers(init?.headers).get('authorization') ?? '';
      return Response.json({ ...input, delivered: true, resourceRef: 'receipt-1', verifiedAt: '2026-12-05T00:00:00.000Z' });
    },
  );
  assert.ok(verifier);
  assert.deepEqual(await verifier.verifyDelivery(input), { delivered: true, resourceRef: 'receipt-1', verifiedAt: '2026-12-05T00:00:00.000Z' });
  assert.equal(authHeader.startsWith('Bearer '), true);
  const mismatch = uniswapModule.createProviderDeliveryVerifierFromEnvironment(
    { UNISWAP_PROVIDER_DELIVERY_VERIFY_URL: 'https://provider.example.test/verify', UNISWAP_PROVIDER_DELIVERY_VERIFY_TOKEN: 'fake-token' },
    async () => Response.json({ ...input, txHash: TX_HASH_2, delivered: true, resourceRef: 'wrong-receipt', verifiedAt: '2026-12-05T00:00:00.000Z' }),
  );
  assert.deepEqual(await mismatch.verifyDelivery(input), { delivered: false, verifiedAt: '' });
});

test('M10-T05 environment constructor wires only the explicitly configured provider receipt verifier', async () => {
  const common = {
    UNISWAP_API_KEY: 'fake-api-key-for-test', UNISWAP_EVM_RPC_URL: 'https://rpc.example.test',
    UNISWAP_OPERATING_PRIVATE_KEY: TEST_PRIVATE_KEY, UNISWAP_CHAIN_ID: '8453', UNISWAP_NETWORK: 'base',
    UNISWAP_ALLOWED_TOKENS: `${WETH_BASE},${USDC_BASE}`, UNISWAP_ALLOWED_RECIPIENTS: PROVIDER,
    UNISWAP_ALLOWED_CONTRACTS: `${ROUTER},${USDC_BASE}`, UNISWAP_BUDGET_CENTS: '500',
  };
  const unconfigured = uniswapModule.createUniswapTreasuryFromEnvironment(common);
  assert.equal(unconfigured.getStatus().providerDeliveryVerificationConfigured, false);
  const configured = uniswapModule.createUniswapTreasuryFromEnvironment({
    ...common,
    UNISWAP_PROVIDER_DELIVERY_VERIFY_URL: 'https://provider.example.test/verify',
    UNISWAP_PROVIDER_DELIVERY_VERIFY_TOKEN: 'fake-provider-token',
  });
  assert.equal(configured.getStatus().providerDeliveryVerificationConfigured, true);
});
