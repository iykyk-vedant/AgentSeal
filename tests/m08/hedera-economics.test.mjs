import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../../apps/api/src/app.ts';
import { createSessionToken, hashPassword, hashSessionToken } from '../../apps/api/src/auth/service.ts';
import { migrate } from '../../apps/api/src/migrate.ts';
import { recordVerifiedDeposit, reserveTaskCredits, settleTaskReservation } from '../../packages/billing/src/service.ts';

const economicsModule = await import('../../packages/hedera/src/economics.ts').catch(() => undefined);
const routesModule = await import('../../apps/api/src/billing/economics-routes.ts').catch(() => undefined);

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m04_test';
const parsed = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) || parsed.pathname !== '/agentseal_m04_test') {
  throw new Error('M08 economics tests require the dedicated loopback agentseal_m04_test database.');
}

const pool = new Pool({ connectionString: databaseUrl });

const M08_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agentseal.operating_capital_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  reference_id text NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 128),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  asset text NOT NULL CHECK (length(asset) BETWEEN 1 AND 40),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  source_label text NOT NULL CHECK (length(source_label) BETWEEN 1 AND 120),
  notes text,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference_id)
);

CREATE TABLE IF NOT EXISTS agentseal.operating_expenses (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  payment_id text NOT NULL CHECK (length(payment_id) BETWEEN 1 AND 128),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  asset text NOT NULL CHECK (length(asset) BETWEEN 1 AND 40),
  observer_account_id text NOT NULL CHECK (observer_account_id ~ '^(?:\\d+\\.){2}\\d+$'),
  recipient_account_id text NOT NULL CHECK (recipient_account_id ~ '^(?:\\d+\\.){2}\\d+$'),
  provider_id text NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 120),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 120),
  funding_source text NOT NULL CHECK (funding_source IN ('earned', 'working-capital')),
  amount_atomic text NOT NULL CHECK (amount_atomic ~ '^[0-9]+$'),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  network_fee_tinybars text NOT NULL DEFAULT '0' CHECK (network_fee_tinybars ~ '^[0-9]+$'),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  consensus_timestamp text NOT NULL CHECK (length(consensus_timestamp) BETWEEN 1 AND 64),
  hashscan_url text NOT NULL CHECK (length(hashscan_url) BETWEEN 1 AND 512),
  status text NOT NULL CHECK (status IN ('CONFIRMED', 'FAILED')),
  delivery_status text NOT NULL CHECK (delivery_status IN ('DELIVERED', 'PENDING', 'FAILED', 'UNVERIFIED')),
  delivery_id text,
  delivery_summary text,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, payment_id),
  UNIQUE (network, transaction_id)
);

CREATE TABLE IF NOT EXISTS agentseal.economic_commitments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  commitment_type text NOT NULL CHECK (commitment_type IN ('CUSTOMER_DEPOSIT', 'USAGE_REVENUE', 'RESOURCE_PURCHASE', 'P_AND_L_SNAPSHOT')),
  reference_id text NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 128),
  commitment_digest char(64) NOT NULL CHECK (commitment_digest ~ '^[a-f0-9]{64}$'),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  topic_id text NOT NULL CHECK (topic_id ~ '^0\\.0\\.[1-9]\\d{0,9}$'),
  topic_sequence bigint NOT NULL CHECK (topic_sequence > 0),
  consensus_timestamp text NOT NULL CHECK (length(consensus_timestamp) BETWEEN 1 AND 64),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  hashscan_url text NOT NULL CHECK (length(hashscan_url) BETWEEN 1 AND 512),
  verification_state text NOT NULL CHECK (verification_state IN ('VERIFIED', 'MISMATCH')),
  payload_json jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, commitment_type, reference_id)
);
`;

const createdTenants = [];
const createdUsers = [];

before(async () => {
  await migrate(pool);
  await pool.query(M08_SCHEMA_SQL);
});

after(async () => {
  if (createdTenants.length > 0) {
    await pool.query('DELETE FROM agentseal.economic_commitments WHERE tenant_id = ANY($1::uuid[])', [createdTenants]);
    await pool.query('DELETE FROM agentseal.operating_expenses WHERE tenant_id = ANY($1::uuid[])', [createdTenants]);
    await pool.query('DELETE FROM agentseal.operating_capital_entries WHERE tenant_id = ANY($1::uuid[])', [createdTenants]);
  }
  await pool.end();
});

async function createTenantActor(role = 'owner') {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const rawSession = createSessionToken();
  const email = `m08-econ-${tenantId}@example.test`;
  const pass = `Pass-${randomBytes(8).toString('hex')}`;
  await pool.query('INSERT INTO agentseal.tenants(id,name) VALUES($1,$2)', [tenantId, `m08-${tenantId.slice(0, 8)}`]);
  await pool.query('INSERT INTO agentseal.users(id,email,password_hash) VALUES($1,$2,$3)', [userId, email, await hashPassword(pass)]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2)', [tenantId, userId]);
  await pool.query('INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role]);
  await pool.query("INSERT INTO agentseal.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSessionToken(rawSession), userId]);
  const projectId = randomUUID();
  await pool.query('INSERT INTO agentseal.projects(id,tenant_id,name,created_by) VALUES($1,$2,$3,$4)', [projectId, tenantId, 'm08-econ-project', userId]);
  createdTenants.push(tenantId);
  createdUsers.push(userId);
  return {
    tenantId,
    userId,
    projectId,
    headers: { authorization: `Bearer ${rawSession}`, 'x-tenant-id': tenantId },
  };
}

test('M08-T01/T06 external payment verifier supports HBAR + HTS and rejects builder self-payment', async () => {
  assert.ok(economicsModule?.createHederaPaymentVerifier, 'packages/hedera/src/economics.ts must export createHederaPaymentVerifier');

  const hbarBody = {
    transactions: [{
      transaction_id: '0.0.1001-1764000000-000000001',
      consensus_timestamp: '1764000000.000000001',
      result: 'SUCCESS',
      charged_tx_fee: 100000,
      transfers: [
        { account: '0.0.1001', amount: -500000000 }, // 5 HBAR outgoing
        { account: '0.0.2002', amount: 499900000 },  // net to treasury (or exact 5 HBAR = 500_000_000 tinybars)
        { account: '0.0.98', amount: 100000 },
      ],
      token_transfers: [],
    }],
  };
  const exactHbarBody = {
    transactions: [{
      transaction_id: '0.0.1001-1764000000-000000001',
      consensus_timestamp: '1764000000.000000001',
      result: 'SUCCESS',
      charged_tx_fee: 100000,
      transfers: [
        { account: '0.0.1001', amount: -500100000 },
        { account: '0.0.2002', amount: 500000000 }, // exact 500_000_000 tinybars = 500 cents at 1_000_000 tinybars/cent
        { account: '0.0.98', amount: 100000 },
      ],
      token_transfers: [],
    }],
  };

  const verifier = economicsModule.createHederaPaymentVerifier({
    network: 'testnet',
    mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com',
    recipientsByTenant: { 'tenant-a': '0.0.2002' },
    acceptedAssets: [
      { kind: 'HBAR', tinybarsPerCent: 1_000_000n },
      { kind: 'HTS', tokenId: '0.0.999', decimals: 6 },
    ],
    disallowedPayerAccounts: ['0.0.2002', '0.0.3003', '0.0.4004'],
    fetcher: async () => new Response(JSON.stringify(exactHbarBody), { status: 200 }),
  });

  const ok = await verifier.verifyDetailed({
    tenantId: 'tenant-a',
    network: 'testnet',
    transactionId: '0.0.1001@1764000000.000000001',
    asset: 'HBAR',
  });
  assert.equal(ok.verified, true);
  assert.equal(ok.receipt.amountCents, 500);
  assert.equal(ok.receipt.payerAccountId, '0.0.1001');
  assert.ok(ok.receipt.hashScanUrl.startsWith('https://hashscan.io/testnet/transaction/'));

  // Builder self-payment must be rejected even if the tx succeeded on-chain
  const selfPayBody = {
    transactions: [{
      transaction_id: '0.0.3003-1764000000-000000002',
      consensus_timestamp: '1764000000.000000002',
      result: 'SUCCESS',
      charged_tx_fee: 100000,
      transfers: [
        { account: '0.0.3003', amount: -500100000 },
        { account: '0.0.2002', amount: 500000000 },
        { account: '0.0.98', amount: 100000 },
      ],
      token_transfers: [],
    }],
  };
  const selfPayVerifier = economicsModule.createHederaPaymentVerifier({
    network: 'testnet',
    mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com',
    recipientsByTenant: { 'tenant-a': '0.0.2002' },
    acceptedAssets: [{ kind: 'HBAR', tinybarsPerCent: 1_000_000n }],
    disallowedPayerAccounts: ['0.0.2002', '0.0.3003'],
    fetcher: async () => new Response(JSON.stringify(selfPayBody), { status: 200 }),
  });
  const selfPayResult = await selfPayVerifier.verifyDetailed({
    tenantId: 'tenant-a',
    network: 'testnet',
    transactionId: '0.0.3003@1764000000.000000002',
    asset: 'HBAR',
  });
  assert.equal(selfPayResult.verified, false);
  assert.equal(selfPayResult.code, 'builder_self_payment_not_eligible');

  // Partial cent / non-exact HBAR amount fails closed
  const partialVerifier = economicsModule.createHederaPaymentVerifier({
    network: 'testnet',
    mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com',
    recipientsByTenant: { 'tenant-a': '0.0.2002' },
    acceptedAssets: [{ kind: 'HBAR', tinybarsPerCent: 1_000_000n }],
    disallowedPayerAccounts: ['0.0.2002'],
    fetcher: async () => new Response(JSON.stringify(hbarBody), { status: 200 }),
  });
  const partialResult = await partialVerifier.verifyDetailed({
    tenantId: 'tenant-a',
    network: 'testnet',
    transactionId: '0.0.1001@1764000000.000000001',
    asset: 'HBAR',
  });
  assert.equal(partialResult.verified, false);
});

test('M08-T03 constrained native signer blocks unallowlisted recipient, caps, duplicate paymentId, and customer liabilities pre-broadcast without exposing private keys', async () => {
  assert.ok(economicsModule?.createConstrainedHederaSigner, 'packages/hedera/src/economics.ts must export createConstrainedHederaSigner');

  let executorCalls = 0;
  const ephemeralTestCredential = `ed25519-test-${randomBytes(16).toString('hex')}`;
  const signer = economicsModule.createConstrainedHederaSigner({
    policy: {
      network: 'testnet',
      observerAccountId: '0.0.5001',
      treasuryAccountId: '0.0.2002',
      allowedRecipients: ['0.0.6001'],
      allowedAssets: ['HBAR', '0.0.999'],
      maxAtomicPerCentByAsset: { HBAR: 1_000_000n, '0.0.999': 100n },
      perTxCapCents: 200,
      dailyBudgetCapCents: 300,
      perTxCapTinybars: 200_000_000n,
    },
    executor: {
      async transfer(req) {
        executorCalls += 1;
        return {
          transactionId: `0.0.5001@1764000001.00000000${executorCalls}`,
          consensusTimestamp: '1764000001.000000001',
          networkFeeTinybars: '50000',
          status: 'SUCCESS',
          receiptRef: `${req.asset}:${req.amountAtomic}`,
        };
      },
    },
    credentialSentinel: ephemeralTestCredential,
  });

  // Private key material must never appear in serialized signer or errors
  assert.equal(JSON.stringify(signer).includes(ephemeralTestCredential), false);
  assert.equal(Object.keys(signer).some((key) => /key|secret|credential/i.test(key)), false);

  const ledgerWithLargeLiabilities = {
    earnedRevenueCents: 50,
    earnedSpentCents: 0,
    workingCapitalFundedCents: 0,
    workingCapitalSpentCents: 0,
    customerLiabilityCents: 50000, // $500 customer liability must NEVER be spendable
    dailySpentCents: 0,
    seenPaymentIds: ['already-paid-1'],
  };

  // 1. Disallowed recipient
  const badRecipient = await signer.executeTransfer({
    paymentId: 'pay-1', network: 'testnet', recipient: '0.0.9999', asset: 'HBAR',
    amountAtomic: '10000000', amountCents: 10, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(badRecipient.ok, false);
  assert.equal(badRecipient.code, 'recipient_not_allowed');
  assert.equal(badRecipient.broadcast, false);

  // 2. Disallowed asset
  const badAsset = await signer.executeTransfer({
    paymentId: 'pay-2', network: 'testnet', recipient: '0.0.6001', asset: '0.0.777',
    amountAtomic: '1000', amountCents: 10, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(badAsset.ok, false);
  assert.equal(badAsset.code, 'asset_not_allowed');

  // 3. Per-tx cap exceeded
  const overTxCap = await signer.executeTransfer({
    paymentId: 'pay-3', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '250000000', amountCents: 250, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, { ...ledgerWithLargeLiabilities, earnedRevenueCents: 1000 });
  assert.equal(overTxCap.ok, false);
  assert.equal(overTxCap.code, 'per_tx_cap_exceeded');

  const understatedAmount = await signer.executeTransfer({
    paymentId: 'pay-understated', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '2000000', amountCents: 1, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, { ...ledgerWithLargeLiabilities, earnedRevenueCents: 1000 });
  assert.equal(understatedAmount.ok, false);
  assert.equal(understatedAmount.code, 'amount_conversion_mismatch');
  assert.equal(understatedAmount.broadcast, false);

  // 4. Daily cap exceeded
  const overDailyCap = await signer.executeTransfer({
    paymentId: 'pay-4', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '150000000', amountCents: 150, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, { ...ledgerWithLargeLiabilities, earnedRevenueCents: 1000, dailySpentCents: 200 });
  assert.equal(overDailyCap.ok, false);
  assert.equal(overDailyCap.code, 'daily_budget_exceeded');

  // 5. Duplicate paymentId
  const dupPay = await signer.executeTransfer({
    paymentId: 'already-paid-1', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '10000000', amountCents: 10, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(dupPay.ok, false);
  assert.equal(dupPay.code, 'duplicate_payment');

  // 6. Attempt to spend customer liabilities (earnedRevenueCents=50, request=100, despite customerLiabilityCents=50000)
  const overEarned = await signer.executeTransfer({
    paymentId: 'pay-5', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '100000000', amountCents: 100, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(overEarned.ok, false);
  assert.equal(overEarned.code, 'insufficient_earned_funds');

  // 7. Invalid fundingSource trying to name customer-liability
  const badSource = await signer.executeTransfer({
    paymentId: 'pay-6', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '10000000', amountCents: 10, fundingSource: 'customer-liability', purpose: 'compute', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(badSource.ok, false);
  assert.equal(badSource.code, 'invalid_funding_source');

  assert.equal(executorCalls, 0, 'blocked transfers must NEVER reach the broadcast executor');

  // 8. Valid transfer within earned funds & caps succeeds
  const allowed = await signer.executeTransfer({
    paymentId: 'pay-ok-1', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
    amountAtomic: '40000000', amountCents: 40, fundingSource: 'earned', purpose: 'compute-unit', providerId: 'prov-1',
  }, ledgerWithLargeLiabilities);
  assert.equal(allowed.ok, true);
  assert.equal(executorCalls, 1);
  assert.ok(allowed.receipt.hashScanUrl.startsWith('https://hashscan.io/testnet/transaction/'));
});

test('M08-T04/T05 resource purchase verifies delivery receipt, publishes redacted HCS commitment, and reconciles P&L', async () => {
  assert.ok(economicsModule?.executeResourcePurchase, 'packages/hedera/src/economics.ts must export executeResourcePurchase');
  assert.ok(economicsModule?.createHcsFinancialCommitmentPublisher, 'packages/hedera/src/economics.ts must export createHcsFinancialCommitmentPublisher');
  assert.ok(economicsModule?.reconcileOperatingEconomics, 'packages/hedera/src/economics.ts must export reconcileOperatingEconomics');

  const signer = economicsModule.createConstrainedHederaSigner({
    policy: {
      network: 'testnet',
      observerAccountId: '0.0.5001',
      treasuryAccountId: '0.0.2002',
      allowedRecipients: ['0.0.6001'],
      allowedAssets: ['HBAR'],
      maxAtomicPerCentByAsset: { HBAR: 1_000_000n },
      perTxCapCents: 500,
      dailyBudgetCapCents: 1000,
    },
    executor: {
      async transfer() {
        return {
          transactionId: '0.0.5001@1764000010.000000001',
          consensusTimestamp: '1764000010.000000001',
          networkFeeTinybars: '100000',
          status: 'SUCCESS',
        };
      },
    },
  });

  const publishedHcs = [];
  const publisher = economicsModule.createHcsFinancialCommitmentPublisher({
    network: 'testnet',
    topicId: '0.0.11717278',
    adapter: {
      async submit(topicId, message) {
        const receipt = { topicId, sequenceNumber: 42, consensusTimestamp: '1764000011.000000001', message, transactionId: '0.0.5001@1764000011.000000001' };
        publishedHcs.push(receipt);
        return receipt;
      },
      async verifyReceipt(receipt, expected) {
        return receipt.topicId === expected.topicId && receipt.message === expected.message;
      },
    },
  });

  const deliveryVerifier = {
    async verifyDelivery(input) {
      assert.equal(input.transactionId, '0.0.5001@1764000010.000000001');
      return { delivered: true, deliveryId: 'deliv-123', resourceSummary: '2 vCPU audit sandbox minute-pack', deliveredAt: '2026-12-05T00:00:00Z' };
    },
  };

  const tenantSecretId = randomUUID();
  const result = await economicsModule.executeResourcePurchase({
    tenantId: tenantSecretId,
    request: {
      paymentId: 'purchase-1',
      network: 'testnet',
      recipient: '0.0.6001',
      asset: 'HBAR',
      amountAtomic: '100000000',
      amountCents: 100,
      fundingSource: 'earned',
      purpose: 'audit-compute',
      providerId: 'provider-compute-1',
    },
    ledger: {
      earnedRevenueCents: 250,
      earnedSpentCents: 0,
      workingCapitalFundedCents: 500,
      workingCapitalSpentCents: 0,
      customerLiabilityCents: 750,
      dailySpentCents: 0,
      seenPaymentIds: [],
    },
    signer,
    deliveryVerifier,
    hcsPublisher: publisher,
    feeCents: 1,
  });

  assert.equal(result.ok, true);
  assert.equal(result.delivery.delivered, true);
  assert.equal(result.delivery.deliveryId, 'deliv-123');
  assert.equal(publishedHcs.length, 1);
  assert.equal(Buffer.byteLength(publishedHcs[0].message, 'utf8') <= 1024, true);
  assert.equal(publishedHcs[0].message.includes(tenantSecretId), false, 'raw tenant ID must be hashed/redacted before HCS');
  assert.equal(publishedHcs[0].message.includes('deliv-123'), false, 'raw delivery ID must be hashed/redacted before HCS');

  const pnl = economicsModule.reconcileOperatingEconomics({
    depositedCents: 1000,
    earnedRevenueCents: 250,
    refundedCents: 0,
    activeReservedCents: 35,
    workingCapitalFundedCents: 500,
    providerExpenses: [
      { id: 'purchase-1', amountCents: 100, feeCents: 1, fundingSource: 'earned', status: 'CONFIRMED', deliveryStatus: 'DELIVERED' },
    ],
    additionalFeesCents: 0,
  });
  assert.equal(pnl.customerLiabilityCents, 750);
  assert.equal(pnl.availableCustomerCreditsCents, 715);
  assert.equal(pnl.earnedFundedExpensesCents, 100);
  assert.equal(pnl.totalFeesCents, 1);
  assert.equal(pnl.contributionCents, 149);
  assert.equal(pnl.remainingEarnedAllocationCents, 150);
  assert.equal(pnl.remainingWorkingCapitalCents, 500);
  assert.equal(pnl.invariants.reconciled, true);
  assert.equal(pnl.invariants.noLiabilityCommingling, true);

  // If earned expenses ever exceeded earned revenue, reconciliation flags commingling!
  const commingled = economicsModule.reconcileOperatingEconomics({
    depositedCents: 1000,
    earnedRevenueCents: 50,
    refundedCents: 0,
    activeReservedCents: 0,
    workingCapitalFundedCents: 0,
    providerExpenses: [
      { id: 'bad-1', amountCents: 100, feeCents: 0, fundingSource: 'earned', status: 'CONFIRMED', deliveryStatus: 'DELIVERED' },
    ],
    additionalFeesCents: 0,
  });
  assert.equal(commingled.invariants.noLiabilityCommingling, false);
  assert.equal(commingled.invariants.reconciled, false);
});

test('M08-T07 backend economics routes enforce role/tenant guards, native transfer caps, HCS commitments, and P&L reconciliation', async () => {
  assert.ok(routesModule?.registerEconomicsRoutes, 'apps/api/src/billing/economics-routes.ts must export registerEconomicsRoutes');

  const owner = await createTenantActor('owner');
  const developer = await createTenantActor('developer');
  const reviewer = await createTenantActor('reviewer');
  const foreignOwner = await createTenantActor('owner');

  // Seed customer deposit ($10.00 = 1000 cents) and one settled task ($0.35 = 35 cents) for owner's tenant
  const txId = `0.0.8888@1764000020.${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
  await recordVerifiedDeposit(owner.tenantId, {
    network: 'testnet',
    asset: '0.0.999',
    transactionId: txId,
    recipient: '0.0.2002',
    payerAccount: '0.0.8888',
    amountCents: 1000,
    verifiedAt: new Date().toISOString(),
  }, pool);

  const taskId = randomUUID();
  const prompt = 'M08 economics settlement fixture';
  const digest = createHash('sha256').update(prompt).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO agentseal.tasks(id,tenant_id,project_id,created_by,idempotency_key,request_sha256,prompt,prompt_sha256,state)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'QUEUED')`,
      [taskId, owner.tenantId, owner.projectId, owner.userId, randomUUID(), digest, prompt, digest],
    );
    await reserveTaskCredits(client, { tenantId: owner.tenantId, taskId });
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  await settleTaskReservation({
    tenantId: owner.tenantId,
    taskId,
    actualActiveMinutes: 75,
    auditPerformed: true,
    executionStarted: true,
    outcome: 'COMPLETED',
  }, pool);

  const signer = economicsModule.createConstrainedHederaSigner({
    policy: {
      network: 'testnet',
      observerAccountId: '0.0.5001',
      treasuryAccountId: '0.0.2002',
      allowedRecipients: ['0.0.6001'],
      allowedAssets: ['HBAR'],
      maxAtomicPerCentByAsset: { HBAR: 1_000_000n },
      perTxCapCents: 20,
      dailyBudgetCapCents: 30,
    },
    executor: {
      async transfer() {
        return {
          transactionId: `0.0.5001@1764000030.${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
          consensusTimestamp: '1764000030.000000001',
          networkFeeTinybars: '100000',
          status: 'SUCCESS',
        };
      },
    },
  });

  const hcsPublisher = economicsModule.createHcsFinancialCommitmentPublisher({
    network: 'testnet',
    topicId: '0.0.11717278',
    adapter: {
      async submit(topicId, message) {
        return {
          topicId,
          sequenceNumber: 101,
          consensusTimestamp: '1764000031.000000001',
          message,
          transactionId: `0.0.5001@1764000031.${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
        };
      },
      async verifyReceipt(receipt, expected) {
        return receipt.topicId === expected.topicId && receipt.message === expected.message;
      },
    },
  });

  const app = createApp({ pool, economics: {
    network: 'testnet',
    observerAccountId: '0.0.5001',
    treasuryAccountId: '0.0.2002',
    nativeSigner: signer,
    hcsPublisher,
    hcsTopicId: '0.0.11717278',
    deliveryVerifier: {
      async verifyDelivery() {
        return { delivered: true, deliveryId: 'deliv-api-1', resourceSummary: 'Hedera compute credits', deliveredAt: new Date().toISOString() };
      },
    },
  } });

  await app.ready();
  try {
    // 1. Unauthenticated -> 401
    const unauth = await app.inject({ method: 'GET', url: '/v1/admin/economics' });
    assert.equal(unauth.statusCode, 401);

    // 2. Non-operator developer & reviewer -> 403
    // Attach developer/reviewer to owner's tenant to verify role boundary on same tenant
    await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [owner.tenantId, developer.userId]);
    await pool.query("INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,'developer') ON CONFLICT DO NOTHING", [owner.tenantId, developer.userId]);
    const devOnOwnerTenantHeaders = { authorization: developer.headers.authorization, 'x-tenant-id': owner.tenantId };
    const devGet = await app.inject({ method: 'GET', url: '/v1/admin/economics', headers: devOnOwnerTenantHeaders });
    assert.equal(devGet.statusCode, 403);

    const revPost = await app.inject({
      method: 'POST', url: '/v1/admin/economics/working-capital', headers: reviewer.headers,
      payload: { amountCents: 100, asset: 'HBAR', network: 'testnet', referenceId: 'wc-rev-denied', sourceLabel: 'Operator reserve' },
    });
    assert.equal(revPost.statusCode, 403);

    // 3. Owner gets reconciled baseline: 1000 deposited, 35 earned revenue, 965 customer liabilities
    const initial = await app.inject({ method: 'GET', url: '/v1/admin/economics', headers: owner.headers });
    assert.equal(initial.statusCode, 200, initial.body);
    const initialJson = initial.json().economics;
    assert.equal(initialJson.summary.depositedCents, 1000);
    assert.equal(initialJson.summary.earnedRevenueCents, 35);
    assert.equal(initialJson.summary.customerLiabilityCents, 965);
    assert.equal(initialJson.deposits[0].hashScanUrl.includes('https://hashscan.io/testnet/transaction/'), true);

    // 4. Foreign owner sees ONLY their own zeroed tenant (no cross-tenant leakage) and cannot pass owner.tenantId
    const foreignGet = await app.inject({ method: 'GET', url: '/v1/admin/economics', headers: foreignOwner.headers });
    assert.equal(foreignGet.statusCode, 200);
    assert.equal(foreignGet.json().economics.summary.depositedCents, 0);
    const crossTenantAttempt = await app.inject({
      method: 'GET', url: '/v1/admin/economics',
      headers: { authorization: foreignOwner.headers.authorization, 'x-tenant-id': owner.tenantId },
    });
    assert.equal(crossTenantAttempt.statusCode, 401);

    // 5. Native transfer over perTxCap (25 > 20) denied before broadcast
    const overCap = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: {
        paymentId: 'api-pay-overcap', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
        amountAtomic: '25000000', amountCents: 25, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
      },
    });
    assert.equal(overCap.statusCode, 422);
    assert.equal(overCap.json().error.code, 'per_tx_cap_exceeded');

    // 6. Native transfer to disallowed recipient denied 403
    const badRecipient = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: {
        paymentId: 'api-pay-badrec', network: 'testnet', recipient: '0.0.9999', asset: 'HBAR',
        amountAtomic: '10000000', amountCents: 10, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
      },
    });
    assert.equal(badRecipient.statusCode, 403);
    assert.equal(badRecipient.json().error.code, 'recipient_not_allowed');

    const understatedPurchase = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: {
        paymentId: 'api-pay-understated', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
        amountAtomic: '2000000', amountCents: 1, fundingSource: 'earned', purpose: 'compute', providerId: 'prov-1',
      },
    });
    assert.equal(understatedPurchase.statusCode, 422);
    assert.equal(understatedPurchase.json().error.code, 'amount_conversion_mismatch');

    // 7. Authorized purchase within cap (15 cents from earned 35 cents) succeeds + records HCS commitment
    const okPurchase = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: {
        paymentId: 'api-pay-ok-1', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
        amountAtomic: '15000000', amountCents: 15, fundingSource: 'earned', purpose: 'inference-credits', providerId: 'prov-1',
      },
    });
    assert.equal(okPurchase.statusCode, 201, okPurchase.body);
    assert.equal(okPurchase.json().expense.deliveryStatus, 'DELIVERED');
    assert.equal(okPurchase.json().commitment.verificationState, 'VERIFIED');

    // 8. Duplicate paymentId rejected 409
    const dupPurchase = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: {
        paymentId: 'api-pay-ok-1', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
        amountAtomic: '15000000', amountCents: 15, fundingSource: 'earned', purpose: 'inference-credits', providerId: 'prov-1',
      },
    });
    assert.equal(dupPurchase.statusCode, 409);

    // 9. Working capital recorded separately from earned revenue & customer liabilities
    const wcRes = await app.inject({
      method: 'POST', url: '/v1/admin/economics/working-capital', headers: owner.headers,
      payload: { amountCents: 500, asset: 'HBAR', network: 'testnet', referenceId: 'wc-seed-1', sourceLabel: 'Prefunded observer HBAR' },
    });
    assert.equal(wcRes.statusCode, 201, wcRes.body);
    assert.equal(wcRes.json().workingCapitalEntry.status, 'PENDING_EXTERNAL_VERIFICATION');
    assert.equal(wcRes.json().economics.summary.workingCapitalFundedCents, 0);

    // 10. Explicit HCS commitment endpoint idempotency
    const commit1 = await app.inject({
      method: 'POST', url: '/v1/admin/economics/commitments', headers: owner.headers,
      payload: {
        commitmentType: 'P_AND_L_SNAPSHOT', referenceId: 'snap-2026-12-05', network: 'testnet',
        asset: 'HBAR', amountCents: 35, feeCents: 1, fundingSource: 'earned',
      },
    });
    assert.equal(commit1.statusCode, 201, commit1.body);
    const commit2 = await app.inject({
      method: 'POST', url: '/v1/admin/economics/commitments', headers: owner.headers,
      payload: {
        commitmentType: 'P_AND_L_SNAPSHOT', referenceId: 'snap-2026-12-05', network: 'testnet',
        asset: 'HBAR', amountCents: 35, feeCents: 1, fundingSource: 'earned',
      },
    });
    assert.equal(commit2.statusCode, 200);
    assert.equal(commit2.json().duplicate, true);

    // 11. Final reconciled P&L check
    const reconciled = await app.inject({ method: 'GET', url: '/v1/admin/economics/reconciliation', headers: owner.headers });
    assert.equal(reconciled.statusCode, 200, reconciled.body);
    const rec = reconciled.json().reconciliation;
    assert.equal(rec.customerLiabilityCents, 965);
    assert.equal(rec.earnedRevenueCents, 35);
    assert.equal(rec.earnedFundedExpensesCents, 15);
    assert.equal(rec.workingCapitalFundedCents, 0);
    assert.equal(rec.invariants.reconciled, true);
    assert.equal(rec.invariants.noLiabilityCommingling, true);
  } finally {
    await app.close();
  }
});

test('M08-T04 durable payment reservation is visible before broadcast and blocks retry after an uncertain transfer result', async () => {
  const owner = await createTenantActor('owner');
  let broadcastCalls = 0;
  const signer = {
    network: 'testnet', observerAccountId: '0.0.5001', treasuryAccountId: '0.0.2002',
    policySummary: () => ({ allowedRecipients: ['0.0.6001'], allowedAssets: ['HBAR'], perTxCapCents: 20, dailyBudgetCapCents: 30 }),
    async executeTransfer() {
      broadcastCalls += 1;
      const attempt = await pool.query(
        `SELECT status FROM agentseal.operating_expense_attempts WHERE tenant_id = $1 AND payment_id = $2`,
        [owner.tenantId, 'durable-before-broadcast'],
      );
      assert.equal(attempt.rows[0]?.status, 'PENDING', 'the committed payment attempt must exist before calling the signer');
      throw new Error('simulated timeout after the provider may have accepted the transfer');
    },
  };
  const app = createApp({ pool, economics: {
    network: 'testnet', nativeSigner: signer, hcsTopicId: '0.0.11717278',
    deliveryVerifier: { async verifyDelivery() { return { delivered: true, deliveryId: 'test-delivery', resourceSummary: 'test resource', deliveredAt: new Date().toISOString() }; } },
    hcsPublisher: { topicId: '0.0.11717278', async publish() { throw new Error('not reached'); } },
  } });
  await app.ready();
  try {
    const payload = {
      paymentId: 'durable-before-broadcast', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR',
      amountAtomic: '1000000', amountCents: 1, fundingSource: 'earned', purpose: 'compute', providerId: 'provider-test',
    };
    const first = await app.inject({ method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers, payload });
    assert.equal(first.statusCode, 502, first.body);
    const durable = await pool.query(
      `SELECT status FROM agentseal.operating_expense_attempts WHERE tenant_id = $1 AND payment_id = $2`,
      [owner.tenantId, payload.paymentId],
    );
    assert.equal(durable.rows[0]?.status, 'PENDING');
    const retry = await app.inject({ method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers, payload });
    assert.equal(retry.statusCode, 409, retry.body);
    assert.equal(broadcastCalls, 1, 'neither concurrent nor later retries may invoke the native signer again');
  } finally {
    await app.close();
    await pool.query('DELETE FROM agentseal.operating_expense_attempts WHERE tenant_id = $1', [owner.tenantId]).catch(() => undefined);
  }
});

test('M08-T04 refuses native purchase before signer when no provider delivery verifier is configured', async () => {
  const owner = await createTenantActor('owner');
  let broadcastCalls = 0;
  const app = createApp({ pool, economics: {
    network: 'testnet', nativeSigner: {
      network: 'testnet', observerAccountId: '0.0.5001', treasuryAccountId: '0.0.2002',
      policySummary: () => ({ allowedRecipients: ['0.0.6001'], allowedAssets: ['HBAR'], perTxCapCents: 20, dailyBudgetCapCents: 30 }),
      async executeTransfer() { broadcastCalls += 1; throw new Error('must not broadcast'); },
    },
    hcsTopicId: '0.0.11717278', hcsPublisher: { topicId: '0.0.11717278', async publish() { throw new Error('must not publish'); } },
  } });
  await app.ready();
  try {
    const response = await app.inject({
      method: 'POST', url: '/v1/admin/economics/purchases', headers: owner.headers,
      payload: { paymentId: 'no-provider-verifier', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR', amountAtomic: '1000000', amountCents: 1, fundingSource: 'earned', purpose: 'compute', providerId: 'provider-test' },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error.code, 'delivery_verifier_required');
    assert.equal(broadcastCalls, 0);
  } finally {
    await app.close();
  }
});

test('M08-T04 provider receipt verifier requires HTTPS and binds delivery to the exact Hedera payment', async () => {
  assert.equal(typeof economicsModule?.createResourceProviderDeliveryVerifierFromEnvironment, 'function');
  assert.equal(economicsModule.createResourceProviderDeliveryVerifierFromEnvironment({}), undefined);
  assert.throws(
    () => economicsModule.createResourceProviderDeliveryVerifierFromEnvironment({ AGENTSEAL_HEDERA_DELIVERY_VERIFY_URL: 'http://provider.example.test/verify', AGENTSEAL_HEDERA_DELIVERY_VERIFY_TOKEN: 'fake-token' }),
    /HTTPS/,
  );
  const request = { paymentId: 'hedera-pay-1', transactionId: '0.0.5001@1764000030.000000001', network: 'testnet', recipient: '0.0.6001', asset: 'HBAR', amountAtomic: '1000000', purpose: 'compute' };
  let receivedAuthorization = '';
  const verifier = economicsModule.createResourceProviderDeliveryVerifierFromEnvironment(
    { AGENTSEAL_HEDERA_DELIVERY_VERIFY_URL: 'https://provider.example.test/verify', AGENTSEAL_HEDERA_DELIVERY_VERIFY_TOKEN: 'do-not-print-this-token' },
    async (_url, init) => {
      receivedAuthorization = new Headers(init?.headers).get('authorization') ?? '';
      return Response.json({ ...request, delivered: true, deliveryId: 'delivery-1', resourceSummary: 'Compute minutes', deliveredAt: '2026-12-05T00:00:00.000Z' });
    },
  );
  assert.ok(verifier);
  const verified = await verifier.verifyDelivery(request);
  assert.equal(verified.delivered, true);
  assert.equal(verified.deliveryId, 'delivery-1');
  assert.equal(receivedAuthorization.startsWith('Bearer '), true);
  const mismatched = economicsModule.createResourceProviderDeliveryVerifierFromEnvironment(
    { AGENTSEAL_HEDERA_DELIVERY_VERIFY_URL: 'https://provider.example.test/verify', AGENTSEAL_HEDERA_DELIVERY_VERIFY_TOKEN: 'fake-token' },
    async () => Response.json({ ...request, recipient: '0.0.9999', delivered: true, deliveryId: 'delivery-2', resourceSummary: 'Compute minutes', deliveredAt: '2026-12-05T00:00:00.000Z' }),
  );
  assert.equal((await mismatched.verifyDelivery(request)).delivered, false);
});

test('M08 server runtime treats the shared evidence network setting as no economics signer configuration', () => {
  assert.equal(typeof economicsModule?.createHieroEconomicsRuntimeFromEnvironment, 'function');
  assert.equal(economicsModule.createHieroEconomicsRuntimeFromEnvironment({ HEDERA_NETWORK: 'testnet' }), undefined);
  assert.throws(
    () => economicsModule.createHieroEconomicsRuntimeFromEnvironment({ HEDERA_NETWORK: 'testnet', HEDERA_OBSERVER_ACCOUNT_ID: '0.0.11597557' }),
    /private key|required|cap|atomic/i,
  );
});
