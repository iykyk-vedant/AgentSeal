import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  type ConstrainedHederaSigner,
  type FinancialCommitmentType,
  type HcsFinancialCommitmentPublisher,
  type HederaNetwork,
  type ReconcileExpenseRow,
  type ResourceProviderDeliveryVerifier,
  executeResourcePurchase,
  hashScanTransactionUrl,
  reconcileOperatingEconomics,
} from '@agentseal/hedera';
import { authenticate, type Principal } from '../auth/service.js';
import { ApiError } from '../errors.js';

export interface EconomicsRoutesOptions {
  network?: HederaNetwork;
  observerAccountId?: string;
  treasuryAccountId?: string;
  nativeSigner?: ConstrainedHederaSigner;
  deliveryVerifier?: ResourceProviderDeliveryVerifier;
  hcsPublisher?: HcsFinancialCommitmentPublisher;
  hcsTopicId?: string;
  operatorTenantIds?: string[];
}

type Queryable = Pool | PoolClient;

const hederaAccountSchema = z.string().regex(/^(?:\d+\.){2}\d+$/);
const positiveIntSchema = z.number().int().positive().max(100_000_000);
const nonNegativeIntSchema = z.number().int().min(0).max(100_000_000);

const workingCapitalSchema = z.object({
  amountCents: positiveIntSchema,
  asset: z.string().min(1).max(40),
  network: z.enum(['testnet', 'mainnet']),
  referenceId: z.string().min(1).max(128),
  sourceLabel: z.string().min(1).max(120),
  notes: z.string().max(400).optional(),
}).strict();

const purchaseSchema = z.object({
  paymentId: z.string().min(1).max(128),
  network: z.enum(['testnet', 'mainnet']),
  recipient: hederaAccountSchema,
  asset: z.string().min(1).max(40),
  amountAtomic: z.string().regex(/^[0-9]+$/).max(40),
  amountCents: positiveIntSchema,
  fundingSource: z.string().min(1).max(40),
  purpose: z.string().min(1).max(120),
  providerId: z.string().min(1).max(120),
  feeCents: nonNegativeIntSchema.optional(),
  memo: z.string().max(100).optional(),
}).strict();

const commitmentSchema = z.object({
  commitmentType: z.enum(['CUSTOMER_DEPOSIT', 'USAGE_REVENUE', 'RESOURCE_PURCHASE', 'P_AND_L_SNAPSHOT']),
  referenceId: z.string().min(1).max(128),
  network: z.enum(['testnet', 'mainnet']),
  asset: z.string().min(1).max(40),
  amountCents: nonNegativeIntSchema,
  feeCents: nonNegativeIntSchema,
  fundingSource: z.enum(['customer-deposit', 'earned', 'working-capital']),
  transactionId: z.string().min(1).max(200).optional(),
  deliveryId: z.string().min(1).max(128).optional(),
}).strict();

function num(value: unknown): number {
  return Number(value ?? 0);
}

function isOperatorRole(roles: readonly string[]): boolean {
  return roles.some((role) => role === 'owner' || role === 'admin' || role === 'operator');
}

async function requireOperator(
  request: FastifyRequest,
  pool: Pool,
  options: EconomicsRoutesOptions,
): Promise<Principal> {
  const principal = await authenticate(request, pool);
  if (!isOperatorRole(principal.roles as readonly string[])) {
    throw new ApiError(403, 'operator_required', 'Only an organization owner or operator can access operating economics.');
  }
  if (options.operatorTenantIds && !options.operatorTenantIds.includes(principal.tenantId)) {
    throw new ApiError(403, 'operator_tenant_denied', 'This organization is not authorized for operator economics.');
  }
  const queryTenant = (request.query as Record<string, unknown> | undefined)?.tenantId;
  if (typeof queryTenant === 'string' && queryTenant !== principal.tenantId) {
    throw new ApiError(403, 'tenant_mismatch', 'Cross-tenant economics access is denied.');
  }
  return principal;
}

function denyStatusCode(code: string): number {
  if (code === 'duplicate_payment') return 409;
  if (['recipient_not_allowed', 'asset_not_allowed', 'network_not_allowed', 'treasury_isolation_violation', 'invalid_funding_source'].includes(code)) {
    return 403;
  }
  if (['hedera_transfer_failed', 'hedera_transfer_unsuccessful'].includes(code)) {
    return 502;
  }
  return 422;
}

async function loadEconomicsSnapshot(db: Queryable, tenantId: string, options: EconomicsRoutesOptions) {
  const q1 = () => db.query(
    `SELECT
      COALESCE(sum(amount_cents) FILTER (WHERE entry_type = 'DEPOSIT'), 0) AS deposited,
      COALESCE(sum(amount_cents) FILTER (WHERE entry_type = 'USAGE_CHARGE'), 0) AS consumed
     FROM agentseal.credit_ledger_entries
     WHERE tenant_id = $1`,
    [tenantId],
  );
  const q2 = () => db.query(
    "SELECT COALESCE(sum(reserved_cents), 0) AS reserved FROM agentseal.credit_reservations WHERE tenant_id = $1 AND status = 'ACTIVE'",
    [tenantId],
  );
  const q3 = () => db.query(
    `SELECT id, network, asset, transaction_id, recipient, amount_cents, verified_at
     FROM agentseal.credit_deposits
     WHERE tenant_id = $1
     ORDER BY verified_at DESC, id DESC
     LIMIT 50`,
    [tenantId],
  );
  const q4 = () => db.query(
    `SELECT id, reference_id, network, asset, amount_cents, source_label, notes, verified, created_at
     FROM agentseal.operating_capital_entries
     WHERE tenant_id = $1 AND verified = true
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [tenantId],
  );
  const q5 = () => db.query(
    `SELECT id, payment_id, network, asset, observer_account_id, recipient_account_id, provider_id, purpose,
            funding_source, amount_atomic, amount_cents, fee_cents, network_fee_tinybars,
            transaction_id, consensus_timestamp, hashscan_url, status, delivery_status, delivery_id, delivery_summary, created_at
     FROM agentseal.operating_expenses
     WHERE tenant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [tenantId],
  );
  const q6 = () => db.query(
    `SELECT COALESCE(sum(amount_cents), 0) AS daily_spent
     FROM agentseal.operating_expenses
     WHERE tenant_id = $1
       AND status <> 'FAILED'
       AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [tenantId],
  );
  const q7 = () => db.query(
    `SELECT id, commitment_type, reference_id, commitment_digest, network, topic_id, topic_sequence,
            consensus_timestamp, transaction_id, hashscan_url, verification_state, created_at
     FROM agentseal.economic_commitments
     WHERE tenant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [tenantId],
  );

  const isSingleClient = 'release' in db;
  const [ledgerTotals, reservations, deposits, capitalEntries, expenseRows, dailySpent, commitmentRows] = isSingleClient
    ? [await q1(), await q2(), await q3(), await q4(), await q5(), await q6(), await q7()]
    : await Promise.all([q1(), q2(), q3(), q4(), q5(), q6(), q7()]);

  const depositedCents = num(ledgerTotals.rows[0]?.deposited);
  const earnedRevenueCents = num(ledgerTotals.rows[0]?.consumed);
  const activeReservedCents = num(reservations.rows[0]?.reserved);
  const workingCapitalFundedCents = capitalEntries.rows.reduce((sum, row) => sum + num(row.amount_cents), 0);

  const reconcileExpenses: ReconcileExpenseRow[] = expenseRows.rows.map((row) => ({
    id: String(row.payment_id),
    amountCents: num(row.amount_cents),
    feeCents: num(row.fee_cents),
    fundingSource: row.funding_source === 'earned' ? 'earned' : 'working-capital',
    status: row.status === 'FAILED' ? 'FAILED' : 'CONFIRMED',
    deliveryStatus: (row.delivery_status as ReconcileExpenseRow['deliveryStatus']) ?? 'UNVERIFIED',
  }));

  const reconciliation = reconcileOperatingEconomics({
    depositedCents,
    earnedRevenueCents,
    refundedCents: 0,
    activeReservedCents,
    workingCapitalFundedCents,
    providerExpenses: reconcileExpenses,
    additionalFeesCents: 0,
  });

  const network: HederaNetwork = options.network ?? options.nativeSigner?.network ?? 'testnet';
  const policySummary = options.nativeSigner?.policySummary() ?? null;
  const dailySpentCents = num(dailySpent.rows[0]?.daily_spent);
  const seenPaymentIds = expenseRows.rows.map((row) => String(row.payment_id));

  return {
    dataSource: 'live' as const,
    network,
    observerAccountId: options.observerAccountId ?? options.nativeSigner?.observerAccountId ?? null,
    treasuryAccountId: options.treasuryAccountId ?? options.nativeSigner?.treasuryAccountId ?? null,
    signerConfigured: Boolean(options.nativeSigner),
    hcsConfigured: Boolean(options.hcsPublisher && options.hcsTopicId),
    hcsTopicId: options.hcsTopicId ?? options.hcsPublisher?.topicId ?? null,
    policySummary: policySummary
      ? {
          allowedRecipients: policySummary.allowedRecipients,
          allowedAssets: policySummary.allowedAssets,
          perTxCapCents: policySummary.perTxCapCents,
          dailyBudgetCapCents: policySummary.dailyBudgetCapCents,
          dailySpentCents,
        }
      : null,
    summary: {
      depositedCents: reconciliation.depositedCents,
      earnedRevenueCents: reconciliation.earnedRevenueCents,
      customerLiabilityCents: reconciliation.customerLiabilityCents,
      activeReservedCents: reconciliation.activeReservedCents,
      availableCustomerCreditsCents: reconciliation.availableCustomerCreditsCents,
      workingCapitalFundedCents: reconciliation.workingCapitalFundedCents,
      workingCapitalSpentCents: reconciliation.workingCapitalExpensesCents,
      remainingWorkingCapitalCents: reconciliation.remainingWorkingCapitalCents,
      earnedFundedExpensesCents: reconciliation.earnedFundedExpensesCents,
      directProviderExpensesCents: reconciliation.directProviderExpensesCents,
      totalFeesCents: reconciliation.totalFeesCents,
      contributionCents: reconciliation.contributionCents,
      remainingEarnedAllocationCents: reconciliation.remainingEarnedAllocationCents,
      dailySpentCents,
      dailyBudgetCapCents: policySummary?.dailyBudgetCapCents ?? 0,
      perTxCapCents: policySummary?.perTxCapCents ?? 0,
    },
    reconciliation,
    seenPaymentIds,
    deposits: deposits.rows.map((row) => {
      const txNetwork: HederaNetwork = row.network === 'mainnet' ? 'mainnet' : 'testnet';
      return {
        id: row.id,
        network: row.network,
        asset: row.asset,
        transactionId: row.transaction_id,
        recipient: row.recipient,
        amountCents: num(row.amount_cents),
        verifiedAt: row.verified_at,
        hashScanUrl: hashScanTransactionUrl(txNetwork, String(row.transaction_id)),
      };
    }),
    workingCapitalEntries: capitalEntries.rows.map((row) => ({
      id: row.id,
      referenceId: row.reference_id,
      network: row.network,
      asset: row.asset,
      amountCents: num(row.amount_cents),
      sourceLabel: row.source_label,
      notes: row.notes,
      verified: true,
      createdAt: row.created_at,
    })),
    expenses: expenseRows.rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      network: row.network,
      asset: row.asset,
      observerAccountId: row.observer_account_id,
      recipientAccountId: row.recipient_account_id,
      providerId: row.provider_id,
      purpose: row.purpose,
      fundingSource: row.funding_source,
      amountAtomic: row.amount_atomic,
      amountCents: num(row.amount_cents),
      feeCents: num(row.fee_cents),
      networkFeeTinybars: row.network_fee_tinybars,
      transactionId: row.transaction_id,
      consensusTimestamp: row.consensus_timestamp,
      hashScanUrl: row.hashscan_url,
      status: row.status,
      deliveryStatus: row.delivery_status,
      deliveryId: row.delivery_id,
      deliverySummary: row.delivery_summary,
      createdAt: row.created_at,
    })),
    commitments: commitmentRows.rows.map((row) => ({
      id: row.id,
      commitmentType: row.commitment_type as FinancialCommitmentType,
      referenceId: row.reference_id,
      commitmentDigest: row.commitment_digest,
      network: row.network,
      topicId: row.topic_id,
      topicSequence: num(row.topic_sequence),
      consensusTimestamp: row.consensus_timestamp,
      transactionId: row.transaction_id,
      hashScanUrl: row.hashscan_url,
      verificationState: row.verification_state,
      createdAt: row.created_at,
    })),
  };
}

/**
 * Registers strict operator/owner-gated Hedera operating economics, constrained native
 * resource purchase, HCS financial commitment, and P&L reconciliation endpoints.
 */
export function registerEconomicsRoutes(
  app: FastifyInstance,
  pool: Pool,
  options: EconomicsRoutesOptions = {},
): void {
  app.get('/v1/admin/economics', async (request) => {
    const principal = await requireOperator(request, pool, options);
    const snapshot = await loadEconomicsSnapshot(pool, principal.tenantId, options);
    const { seenPaymentIds: _ignored, ...economics } = snapshot;
    return { economics };
  });

  app.get('/v1/admin/economics/reconciliation', async (request) => {
    const principal = await requireOperator(request, pool, options);
    const snapshot = await loadEconomicsSnapshot(pool, principal.tenantId, options);
    return {
      reconciliation: snapshot.reconciliation,
      summary: snapshot.summary,
    };
  });

  app.post('/v1/admin/economics/working-capital', async (request, reply) => {
    const principal = await requireOperator(request, pool, options);
    const input = workingCapitalSchema.parse(request.body);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM agentseal.tenants WHERE id = $1 FOR UPDATE', [principal.tenantId]);
      const dup = await client.query(
        'SELECT id FROM agentseal.operating_capital_entries WHERE tenant_id = $1 AND reference_id = $2',
        [principal.tenantId, input.referenceId],
      );
      if (dup.rowCount) {
        throw new ApiError(409, 'duplicate_working_capital_entry', 'A working capital entry with this reference ID already exists.');
      }
      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO agentseal.operating_capital_entries(id, tenant_id, reference_id, network, asset, amount_cents, source_label, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, reference_id, network, asset, amount_cents, source_label, notes, verified, created_at`,
        [id, principal.tenantId, input.referenceId, input.network, input.asset, input.amountCents, input.sourceLabel, input.notes ?? null, principal.userId],
      );
      const auditPayload = JSON.stringify({ referenceId: input.referenceId, network: input.network, asset: input.asset, amountCents: input.amountCents, verified: false });
      await client.query(
        `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
         VALUES ($1, $2, $3, 'operating_capital', $4, 'economics.working_capital_attested_pending_verification', $5::jsonb)`,
        [randomUUID(), principal.tenantId, principal.userId, id, auditPayload],
      );
      await client.query(
        `INSERT INTO agentseal.outbox_events(id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1, $2, 'economics', $3, 'economics.working_capital_attested_pending_verification', $4::jsonb)`,
        [randomUUID(), principal.tenantId, id, auditPayload],
      );
      await client.query('COMMIT');

      const snapshot = await loadEconomicsSnapshot(pool, principal.tenantId, options);
      const { seenPaymentIds: _ignored, ...economics } = snapshot;
      const row = inserted.rows[0]!;
      return reply.code(201).send({
        workingCapitalEntry: {
          id: row.id,
          referenceId: row.reference_id,
          network: row.network,
          asset: row.asset,
          amountCents: num(row.amount_cents),
          sourceLabel: row.source_label,
          notes: row.notes,
          verified: row.verified,
          status: 'PENDING_EXTERNAL_VERIFICATION',
          createdAt: row.created_at,
        },
        economics,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/v1/admin/economics/purchases', async (request, reply) => {
    const principal = await requireOperator(request, pool, options);
    const input = purchaseSchema.parse(request.body);
    if (!options.nativeSigner) {
      throw new ApiError(503, 'native_signer_unavailable', 'Constrained Hedera native signer is not configured.');
    }
    if (!options.deliveryVerifier) {
      throw new ApiError(503, 'delivery_verifier_required', 'Verified provider delivery is required before any native purchase can be sent.');
    }
    if (!options.hcsPublisher || !options.hcsTopicId) {
      throw new ApiError(503, 'hcs_unconfigured', 'A verified financial HCS publisher is required before any native purchase can be sent.');
    }

    const client = await pool.connect();
    try {
      const requestHash = createHash('sha256').update(JSON.stringify({
        network: input.network, recipient: input.recipient, asset: input.asset, amountAtomic: input.amountAtomic,
        amountCents: input.amountCents, fundingSource: input.fundingSource, purpose: input.purpose,
        providerId: input.providerId, feeCents: input.feeCents ?? 0, memo: input.memo ?? null,
      })).digest('hex');

      await client.query('BEGIN');
      const reservation = await client.query(
        `INSERT INTO agentseal.operating_expense_attempts(id, tenant_id, payment_id, request_hash, status, created_by)
         VALUES ($1,$2,$3,$4,'PENDING',$5)
         ON CONFLICT (tenant_id, payment_id) DO NOTHING
         RETURNING id`,
        [randomUUID(), principal.tenantId, input.paymentId, requestHash, principal.userId],
      );
      if (!reservation.rowCount) {
        await client.query('COMMIT');
        throw new ApiError(409, 'duplicate_payment', 'This payment ID is already reserved or has a recorded result. Reconcile pending attempts before using a new payment ID.');
      }
      await client.query('COMMIT');

      await client.query('BEGIN');
      await client.query('SELECT id FROM agentseal.tenants WHERE id = $1 FOR UPDATE', [principal.tenantId]);
      const priorPending = await client.query(
        `SELECT payment_id FROM agentseal.operating_expense_attempts
         WHERE tenant_id = $1 AND status = 'PENDING' AND payment_id <> $2
           AND created_at <= (SELECT created_at FROM agentseal.operating_expense_attempts WHERE tenant_id=$1 AND payment_id=$2)
         ORDER BY created_at LIMIT 1`,
        [principal.tenantId, input.paymentId],
      );
      if (priorPending.rowCount) {
        await client.query(
          `UPDATE agentseal.operating_expense_attempts SET status='FAILED', failure_code='prior_attempt_requires_reconciliation', updated_at=now()
           WHERE tenant_id=$1 AND payment_id=$2 AND status='PENDING'`,
          [principal.tenantId, input.paymentId],
        );
        await client.query('COMMIT');
        throw new ApiError(409, 'pending_payment_requires_reconciliation', 'An earlier native payment has an uncertain outcome; reconcile it before another purchase.');
      }
      const snapshot = await loadEconomicsSnapshot(client, principal.tenantId, options);

      let outcome: Awaited<ReturnType<typeof executeResourcePurchase>>;
      try {
        outcome = await executeResourcePurchase({
        tenantId: principal.tenantId,
        request: {
          paymentId: input.paymentId,
          network: input.network,
          recipient: input.recipient,
          asset: input.asset,
          amountAtomic: input.amountAtomic,
          amountCents: input.amountCents,
          fundingSource: input.fundingSource,
          purpose: input.purpose,
          providerId: input.providerId,
          ...(input.memo ? { memo: input.memo } : {}),
        },
        ledger: {
          earnedRevenueCents: snapshot.summary.earnedRevenueCents,
          earnedSpentCents: snapshot.summary.earnedFundedExpensesCents,
          workingCapitalFundedCents: snapshot.summary.workingCapitalFundedCents,
          workingCapitalSpentCents: snapshot.summary.workingCapitalSpentCents,
          customerLiabilityCents: snapshot.summary.customerLiabilityCents,
          dailySpentCents: snapshot.summary.dailySpentCents,
          seenPaymentIds: snapshot.seenPaymentIds,
        },
        signer: options.nativeSigner,
        deliveryVerifier: options.deliveryVerifier,
        hcsPublisher: options.hcsPublisher,
        feeCents: input.feeCents ?? 0,
        });
      } catch {
        throw new ApiError(502, 'payment_outcome_unknown', 'The native payment outcome could not be confirmed. Its payment ID is locked for manual reconciliation and cannot be retried.');
      }

      if (!outcome.ok) {
        if (!outcome.broadcast) {
          await client.query(
            `UPDATE agentseal.operating_expense_attempts SET status='FAILED', failure_code=$3, updated_at=now()
             WHERE tenant_id=$1 AND payment_id=$2 AND status='PENDING'`,
            [principal.tenantId, input.paymentId, outcome.code],
          );
        }
        const denyId = randomUUID();
        await client.query(
          `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
           VALUES ($1, $2, $3, 'operating_expense', $4, 'economics.native_transfer_denied', $5::jsonb)`,
          [
            randomUUID(),
            principal.tenantId,
            principal.userId,
            denyId,
            JSON.stringify({
              paymentId: input.paymentId,
              code: outcome.code,
              recipient: input.recipient,
              asset: input.asset,
              amountCents: input.amountCents,
              fundingSource: input.fundingSource,
              broadcast: outcome.broadcast,
            }),
          ],
        );
        await client.query('COMMIT');
        if (outcome.broadcast) throw new ApiError(502, 'payment_outcome_unknown', 'The network reported an uncertain transfer result. This payment ID is locked for manual reconciliation.');
        throw new ApiError(denyStatusCode(outcome.code), outcome.code, outcome.reason);
      }

      const expenseId = randomUUID();
      const insertedExpense = await client.query(
        `INSERT INTO agentseal.operating_expenses(
           id, tenant_id, payment_id, network, asset, observer_account_id, recipient_account_id,
           provider_id, purpose, funding_source, amount_atomic, amount_cents, fee_cents,
           network_fee_tinybars, transaction_id, consensus_timestamp, hashscan_url, status,
           delivery_status, delivery_id, delivery_summary, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'CONFIRMED',$18,$19,$20,$21)
         RETURNING id, payment_id, network, asset, observer_account_id, recipient_account_id,
                   provider_id, purpose, funding_source, amount_atomic, amount_cents, fee_cents,
                   network_fee_tinybars, transaction_id, consensus_timestamp, hashscan_url, status,
                   delivery_status, delivery_id, delivery_summary, created_at`,
        [
          expenseId,
          principal.tenantId,
          outcome.receipt.paymentId,
          outcome.receipt.network,
          outcome.receipt.asset,
          outcome.receipt.observerAccountId,
          outcome.receipt.recipient,
          input.providerId,
          input.purpose,
          outcome.receipt.fundingSource,
          outcome.receipt.amountAtomic,
          outcome.receipt.amountCents,
          input.feeCents ?? 0,
          outcome.receipt.networkFeeTinybars,
          outcome.receipt.transactionId,
          outcome.receipt.consensusTimestamp,
          outcome.receipt.hashScanUrl,
          outcome.delivery.status,
          outcome.delivery.deliveryId ?? null,
          outcome.delivery.resourceSummary ?? null,
          principal.userId,
        ],
      );

      let commitmentRow: Record<string, unknown> | null = null;
      if (outcome.commitment) {
        const commitmentId = randomUUID();
        const insertedCommitment = await client.query(
          `INSERT INTO agentseal.economic_commitments(
             id, tenant_id, commitment_type, reference_id, commitment_digest, network,
             topic_id, topic_sequence, consensus_timestamp, transaction_id, hashscan_url,
             verification_state, payload_json, created_by
           ) VALUES ($1,$2,'RESOURCE_PURCHASE',$3,$4,$5,$6,$7,$8,$9,$10,'VERIFIED',$11::jsonb,$12)
           RETURNING id, commitment_type, reference_id, commitment_digest, network, topic_id,
                     topic_sequence, consensus_timestamp, transaction_id, hashscan_url, verification_state, created_at`,
          [
            commitmentId,
            principal.tenantId,
            outcome.receipt.paymentId,
            outcome.commitment.commitmentDigest,
            outcome.receipt.network,
            outcome.commitment.topicId,
            outcome.commitment.sequenceNumber,
            outcome.commitment.consensusTimestamp,
            outcome.commitment.transactionId,
            outcome.commitment.hashScanUrl,
            outcome.commitment.message,
            principal.userId,
          ],
        );
        const cRow = insertedCommitment.rows[0]!;
        commitmentRow = {
          id: cRow.id,
          commitmentType: cRow.commitment_type,
          referenceId: cRow.reference_id,
          commitmentDigest: cRow.commitment_digest,
          network: cRow.network,
          topicId: cRow.topic_id,
          topicSequence: num(cRow.topic_sequence),
          consensusTimestamp: cRow.consensus_timestamp,
          transactionId: cRow.transaction_id,
          hashScanUrl: cRow.hashscan_url,
          verificationState: cRow.verification_state,
          createdAt: cRow.created_at,
        };
      }

      const eventPayload = JSON.stringify({
        paymentId: outcome.receipt.paymentId,
        transactionId: outcome.receipt.transactionId,
        amountCents: outcome.receipt.amountCents,
        fundingSource: outcome.receipt.fundingSource,
        deliveryStatus: outcome.delivery.status,
      });
      await client.query(
        `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
         VALUES ($1, $2, $3, 'operating_expense', $4, 'economics.resource_purchased', $5::jsonb)`,
        [randomUUID(), principal.tenantId, principal.userId, expenseId, eventPayload],
      );
      await client.query(
        `INSERT INTO agentseal.outbox_events(id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1, $2, 'economics', $3, 'economics.resource_purchased', $4::jsonb)`,
        [randomUUID(), principal.tenantId, expenseId, eventPayload],
      );
      await client.query(
        `UPDATE agentseal.operating_expense_attempts SET status='COMPLETED', transaction_id=$3, updated_at=now()
         WHERE tenant_id=$1 AND payment_id=$2 AND status='PENDING'`,
        [principal.tenantId, input.paymentId, outcome.receipt.transactionId],
      );
      await client.query('COMMIT');

      const updated = await loadEconomicsSnapshot(pool, principal.tenantId, options);
      const { seenPaymentIds: _ignored, ...economics } = updated;
      const eRow = insertedExpense.rows[0]!;
      return reply.code(201).send({
        expense: {
          id: eRow.id,
          paymentId: eRow.payment_id,
          network: eRow.network,
          asset: eRow.asset,
          observerAccountId: eRow.observer_account_id,
          recipientAccountId: eRow.recipient_account_id,
          providerId: eRow.provider_id,
          purpose: eRow.purpose,
          fundingSource: eRow.funding_source,
          amountAtomic: eRow.amount_atomic,
          amountCents: num(eRow.amount_cents),
          feeCents: num(eRow.fee_cents),
          networkFeeTinybars: eRow.network_fee_tinybars,
          transactionId: eRow.transaction_id,
          consensusTimestamp: eRow.consensus_timestamp,
          hashScanUrl: eRow.hashscan_url,
          status: eRow.status,
          deliveryStatus: eRow.delivery_status,
          deliveryId: eRow.delivery_id,
          deliverySummary: eRow.delivery_summary,
          createdAt: eRow.created_at,
        },
        commitment: commitmentRow,
        economics,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post('/v1/admin/economics/commitments', async (request, reply) => {
    const principal = await requireOperator(request, pool, options);
    const input = commitmentSchema.parse(request.body);
    if (!options.hcsPublisher || !options.hcsTopicId) {
      throw new ApiError(503, 'hcs_unconfigured', 'HCS financial commitment publisher is not configured.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM agentseal.tenants WHERE id = $1 FOR UPDATE', [principal.tenantId]);
      const existing = await client.query(
        `SELECT id, commitment_type, reference_id, commitment_digest, network, topic_id, topic_sequence,
                consensus_timestamp, transaction_id, hashscan_url, verification_state, created_at
         FROM agentseal.economic_commitments
         WHERE tenant_id = $1 AND commitment_type = $2 AND reference_id = $3`,
        [principal.tenantId, input.commitmentType, input.referenceId],
      );
      if (existing.rowCount && existing.rows[0]?.verification_state === 'VERIFIED') {
        await client.query('COMMIT');
        const prev = existing.rows[0]!;
        return reply.code(200).send({
          duplicate: true,
          commitment: {
            id: prev.id,
            commitmentType: prev.commitment_type,
            referenceId: prev.reference_id,
            commitmentDigest: prev.commitment_digest,
            network: prev.network,
            topicId: prev.topic_id,
            topicSequence: num(prev.topic_sequence),
            consensusTimestamp: prev.consensus_timestamp,
            transactionId: prev.transaction_id,
            hashScanUrl: prev.hashscan_url,
            verificationState: prev.verification_state,
            createdAt: prev.created_at,
          },
        });
      }

      const published = await options.hcsPublisher.publish({
        tenantId: principal.tenantId,
        commitmentType: input.commitmentType,
        referenceId: input.referenceId,
        network: input.network,
        asset: input.asset,
        amountCents: input.amountCents,
        feeCents: input.feeCents,
        fundingSource: input.fundingSource,
        ...(input.transactionId ? { transactionId: input.transactionId } : {}),
        ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
      });

      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO agentseal.economic_commitments(
           id, tenant_id, commitment_type, reference_id, commitment_digest, network,
           topic_id, topic_sequence, consensus_timestamp, transaction_id, hashscan_url,
           verification_state, payload_json, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'VERIFIED',$12::jsonb,$13)
         RETURNING id, commitment_type, reference_id, commitment_digest, network, topic_id,
                   topic_sequence, consensus_timestamp, transaction_id, hashscan_url, verification_state, created_at`,
        [
          id,
          principal.tenantId,
          input.commitmentType,
          input.referenceId,
          published.commitmentDigest,
          input.network,
          published.topicId,
          published.sequenceNumber,
          published.consensusTimestamp,
          published.transactionId,
          published.hashScanUrl,
          published.message,
          principal.userId,
        ],
      );
      await client.query(
        `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
         VALUES ($1, $2, $3, 'economic_commitment', $4, 'economics.hcs_commitment_recorded', $5::jsonb)`,
        [
          randomUUID(),
          principal.tenantId,
          principal.userId,
          id,
          JSON.stringify({
            commitmentType: input.commitmentType,
            topicId: published.topicId,
            sequenceNumber: published.sequenceNumber,
            commitmentDigest: published.commitmentDigest,
          }),
        ],
      );
      await client.query('COMMIT');
      const row = inserted.rows[0]!;
      return reply.code(201).send({
        duplicate: false,
        commitment: {
          id: row.id,
          commitmentType: row.commitment_type,
          referenceId: row.reference_id,
          commitmentDigest: row.commitment_digest,
          network: row.network,
          topicId: row.topic_id,
          topicSequence: num(row.topic_sequence),
          consensusTimestamp: row.consensus_timestamp,
          transactionId: row.transaction_id,
          hashScanUrl: row.hashscan_url,
          verificationState: row.verification_state,
          createdAt: row.created_at,
        },
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}
