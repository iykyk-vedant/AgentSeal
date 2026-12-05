import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import {
  UniswapTreasuryError,
  type UniswapTreasuryService,
} from '@agentseal/billing/uniswap';
import { authorizeBridgeCredit } from '@agentseal/policy';
import { authenticate, type Principal } from '../auth/service.js';
import { ApiError } from '../errors.js';

const addressSchema = z.string().regex(/^0x[a-fA-F0-9]{40}$/) as unknown as z.ZodType<`0x${string}`>;
const txHashSchema = z.string().regex(/^0x[a-fA-F0-9]{64}$/) as unknown as z.ZodType<`0x${string}`>;
const positiveDigitsSchema = z.string().regex(/^[1-9][0-9]{0,77}$/);

const quoteRequestSchema = z.object({
  chainId: z.number().int().positive(),
  tokenIn: addressSchema,
  tokenOut: addressSchema,
  amountIn: positiveDigitsSchema,
  maxSlippageBps: z.number().int().min(0).max(10_000),
}).strict();

const swapRequestSchema = z.object({
  paymentId: z.string().min(1).max(200),
  chainId: z.number().int().positive(),
  network: z.string().min(1).max(40),
  tokenIn: addressSchema,
  tokenOut: addressSchema,
  amountIn: positiveDigitsSchema,
  amountCents: z.number().int().positive().max(100_000_000),
  source: z.enum(['earned', 'prefunded-capital']),
  maxSlippageBps: z.number().int().min(0).max(10_000),
  feeCents: z.number().int().min(0).max(100_000_000).optional(),
}).strict();

const providerPayRequestSchema = z.object({
  invoiceId: z.string().min(1).max(200),
  paymentId: z.string().min(1).max(200),
  providerId: z.string().min(1).max(120),
  network: z.string().min(1).max(40),
  chainId: z.number().int().positive(),
  token: addressSchema,
  recipient: addressSchema,
  amountUnits: positiveDigitsSchema,
  amountCents: z.number().int().positive().max(100_000_000),
  source: z.enum(['earned', 'prefunded-capital']),
  resourceDescription: z.string().min(1).max(500),
  feeCents: z.number().int().min(0).max(100_000_000).optional(),
}).strict();

const capitalRequestSchema = z.object({
  capitalId: z.string().min(1).max(200),
  network: z.string().min(1).max(40),
  asset: z.string().min(1).max(40),
  amountCents: z.number().int().positive().max(100_000_000),
  txHash: txHashSchema.optional(),
}).strict();

const allocationRequestSchema = z.object({
  allocationId: z.string().min(1).max(200),
  network: z.string().min(1).max(40),
  asset: z.string().min(1).max(40),
  amountCents: z.number().int().positive().max(100_000_000),
}).strict();

const bridgeCreateSchema = z.object({
  bridgeId: z.string().min(1).max(200),
  sourceNetwork: z.string().min(1).max(40),
  destinationNetwork: z.string().min(1).max(40),
  asset: z.string().min(1).max(40),
  destinationAddress: addressSchema,
  expectedAmountCents: z.number().int().positive().max(100_000_000),
}).strict();

const bridgeReconcileSchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'FAILED']),
  actualRecipient: addressSchema,
  actualAsset: z.string().min(1).max(40),
  actualAmountCents: z.number().int().min(0).max(100_000_000),
  txHash: txHashSchema.optional(),
}).strict();

function assertTreasuryOperator(principal: Principal): void {
  const roles = principal.roles as string[];
  if (!roles.includes('owner') && !roles.includes('operator') && !roles.includes('admin')) {
    throw new ApiError(
      403,
      'treasury_operator_required',
      'Only an organization owner or treasury operator can access operating treasury controls.',
    );
  }
}

function requireTreasuryService(treasuryService?: UniswapTreasuryService): UniswapTreasuryService {
  if (!treasuryService) {
    throw new ApiError(
      503,
      'uniswap_treasury_unavailable',
      'Uniswap operating treasury is not configured. No swap or provider payment was executed.',
    );
  }
  return treasuryService;
}

function mapTreasuryError(error: unknown): never {
  if (error instanceof UniswapTreasuryError) {
    throw new ApiError(error.statusCode, error.code, error.message);
  }
  if (error instanceof Error && error.name === 'UniswapTreasuryError') {
    const typed = error as Error & { statusCode?: unknown; code?: unknown };
    if (typeof typed.statusCode === 'number' && typeof typed.code === 'string') {
      throw new ApiError(typed.statusCode, typed.code, typed.message);
    }
  }
  throw error;
}

async function reserveOperation(pool: Pool, tenantId: string, operationType: 'swap' | 'provider-payment', operationId: string, input: unknown): Promise<void> {
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO agentseal.treasury_operations(id, tenant_id, operation_type, operation_id, request_hash, status)
       VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(tenant_id, operation_type, operation_id) DO NOTHING RETURNING id`,
      [randomUUID(), tenantId, operationType, operationId, requestHash],
    );
    if (inserted.rowCount === 1) {
      await client.query('COMMIT');
      return;
    }
    const existing = await client.query(
      `SELECT request_hash, status, result FROM agentseal.treasury_operations
       WHERE tenant_id=$1 AND operation_type=$2 AND operation_id=$3 FOR UPDATE`,
      [tenantId, operationType, operationId],
    );
    await client.query('COMMIT');
    const row = existing.rows[0];
    if (!row || row.request_hash !== requestHash) {
      throw new ApiError(409, 'idempotency_key_reused', 'This treasury operation ID was already used with a different request.');
    }
    if (row.status === 'completed' && row.result) {
      throw new ApiError(409, 'duplicate_treasury_operation', 'This treasury payment ID has already been completed.');
    }
    throw new ApiError(409, 'treasury_operation_in_progress', 'This treasury operation is already reserved and requires reconciliation before retry.');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may already be committed */ }
    throw error;
  } finally {
    client.release();
  }
}

async function completeOperation(pool: Pool, tenantId: string, operationType: 'swap' | 'provider-payment', operationId: string, result: unknown, ledgerInsert: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ledgerInsert(client);
    await client.query(
      `UPDATE agentseal.treasury_operations SET status='completed', result=$4::jsonb, updated_at=now()
       WHERE tenant_id=$1 AND operation_type=$2 AND operation_id=$3 AND status='pending'`,
      [tenantId, operationType, operationId, JSON.stringify(result)],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function failOperation(pool: Pool, tenantId: string, operationType: 'swap' | 'provider-payment', operationId: string, error: unknown): Promise<void> {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'execution_failed';
  await pool.query(
    `UPDATE agentseal.treasury_operations SET status='failed', error_code=$4, updated_at=now()
     WHERE tenant_id=$1 AND operation_type=$2 AND operation_id=$3 AND status='pending'`,
    [tenantId, operationType, operationId, code.slice(0, 120)],
  );
}

export function registerTreasuryRoutes(
  app: FastifyInstance,
  pool: Pool,
  treasuryService?: UniswapTreasuryService,
): void {
  app.get('/v1/treasury/status', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    return {
      configured: Boolean(treasuryService),
      status: treasuryService ? treasuryService.getStatus() : null,
    };
  });

  app.get('/v1/treasury/reconciliation', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const [capital, swaps, providerPayments, bridges] = await Promise.all([
      pool.query('SELECT * FROM agentseal.treasury_capital_entries WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query('SELECT * FROM agentseal.treasury_swaps WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query('SELECT * FROM agentseal.treasury_provider_payments WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query('SELECT * FROM agentseal.treasury_bridges WHERE tenant_id=$1 ORDER BY updated_at DESC LIMIT 100', [principal.tenantId]),
    ]);
    const sum = (rows: Array<Record<string, unknown>>, key: string) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
    const capRows = capital.rows as Array<Record<string, unknown>>;
    const swapRows = swaps.rows as Array<Record<string, unknown>>;
    const payRows = providerPayments.rows as Array<Record<string, unknown>>;
    const bridgeRows = bridges.rows as Array<Record<string, unknown>>;
    const current = service.getReconciliation();
    return { reconciliation: {
      ...current,
      earnedRevenueCents: sum(capRows.filter((row) => row.source === 'earned'), 'amount_cents'),
      prefundedWorkingCapitalCents: sum(capRows.filter((row) => row.source === 'prefunded-capital'), 'amount_cents'),
      providerExpensesCents: sum(payRows, 'amount_cents'),
      swapPrincipalCents: sum(swapRows, 'amount_cents'),
      feesCents: sum(swapRows, 'fee_cents') + sum(payRows, 'fee_cents'),
      swapsCount: swapRows.length,
      providerPaymentsCount: payRows.length,
      bridgePendingCents: sum(bridgeRows.filter((row) => row.status === 'PENDING'), 'expected_amount_cents'),
      bridgeFailedCents: sum(bridgeRows.filter((row) => row.status === 'FAILED'), 'expected_amount_cents'),
      bridgeConfirmedCents: sum(bridgeRows.filter((row) => row.status === 'CONFIRMED'), 'destination_credited_cents'),
      swaps: swapRows,
      providerPayments: payRows,
      bridges: bridgeRows,
      capitalEntries: capRows,
    } };
  });

  app.get('/v1/treasury/history', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const [quotes, swaps, providerPayments, capital, bridges, allocations] = await Promise.all([
      pool.query('SELECT quote_id, chain_id, token_in, token_out, amount_in, quote, created_at FROM agentseal.treasury_quotes WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query('SELECT payment_id, routing, quote_id, chain_id, network, token_in, token_out, amount_in, output_delta, amount_cents, fee_cents, source, approval_tx_hash, swap_tx_hash, block_number, created_at FROM agentseal.treasury_swaps WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query('SELECT payment_id, invoice_id, provider_id, chain_id, network, token, recipient, amount_units, amount_cents, fee_cents, source, resource_description, tx_hash, block_number, delivery, created_at FROM agentseal.treasury_provider_payments WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100', [principal.tenantId]),
      pool.query("SELECT capital_id, source, network, asset, amount_cents, tx_hash, created_at FROM agentseal.treasury_capital_entries WHERE tenant_id=$1 AND source='prefunded-capital' ORDER BY created_at DESC LIMIT 100", [principal.tenantId]),
      pool.query('SELECT bridge_id, source_network, destination_network, asset, destination_address, expected_amount_cents, actual_amount_cents, destination_credited_cents, status, tx_hash, updated_at FROM agentseal.treasury_bridges WHERE tenant_id=$1 ORDER BY updated_at DESC LIMIT 100', [principal.tenantId]),
      pool.query("SELECT capital_id AS allocation_id, network, asset, amount_cents, created_at FROM agentseal.treasury_capital_entries WHERE tenant_id=$1 AND source='earned' ORDER BY created_at DESC LIMIT 100", [principal.tenantId]),
    ]);
    return { history: { quotes: quotes.rows, swaps: swaps.rows, providerPayments: providerPayments.rows, capital: capital.rows, earnedAllocations: allocations.rows, bridges: bridges.rows } };
  });

  app.post('/v1/treasury/quote', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = quoteRequestSchema.parse(request.body);
    try {
      const quote = await service.requestQuote(input);
      await pool.query(
        `INSERT INTO agentseal.treasury_quotes(id, tenant_id, quote_id, chain_id, token_in, token_out, amount_in, quote)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [randomUUID(), principal.tenantId, quote.quoteId, input.chainId, input.tokenIn, input.tokenOut, input.amountIn, JSON.stringify(quote)],
      );
      return { quote };
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/swap', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = swapRequestSchema.parse(request.body);
    await reserveOperation(pool, principal.tenantId, 'swap', input.paymentId, input);
    try {
      const swap = await service.executeSwap(input);
      const serialized = { ...swap, outputDelta: swap.outputDelta.toString() };
      await completeOperation(pool, principal.tenantId, 'swap', input.paymentId, serialized, async (client) => {
        await client.query(
          `INSERT INTO agentseal.treasury_swaps(id, tenant_id, payment_id, routing, quote_id, chain_id, network, token_in, token_out, amount_in, output_delta, amount_cents, fee_cents, source, approval_tx_hash, swap_tx_hash, block_number)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [randomUUID(), principal.tenantId, swap.paymentId, swap.routing, swap.quoteId, input.chainId, input.network, swap.tokenIn, swap.tokenOut, swap.amountIn, swap.outputDelta.toString(), input.amountCents, swap.feeCents, input.source, swap.approvalTxHash ?? null, swap.swapTxHash, swap.blockNumber],
        );
      });
      return {
        swap: serialized,
      };
    } catch (error) {
      await failOperation(pool, principal.tenantId, 'swap', input.paymentId, error);
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/provider-pay', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = providerPayRequestSchema.parse(request.body);
    await reserveOperation(pool, principal.tenantId, 'provider-payment', input.paymentId, input);
    try {
      const payment = await service.payProviderInvoice(input);
      await completeOperation(pool, principal.tenantId, 'provider-payment', input.paymentId, payment, async (client) => {
        await client.query(
          `INSERT INTO agentseal.treasury_provider_payments(id, tenant_id, payment_id, invoice_id, provider_id, chain_id, network, token, recipient, amount_units, amount_cents, fee_cents, source, resource_description, tx_hash, block_number, delivery)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb)`,
          [randomUUID(), principal.tenantId, payment.paymentId, payment.invoiceId, payment.providerId, input.chainId, input.network, input.token, input.recipient, input.amountUnits, payment.amountCents, input.feeCents ?? 0, payment.source, input.resourceDescription, payment.txHash, payment.blockNumber, JSON.stringify(payment.delivery)],
        );
      });
      return { payment };
    } catch (error) {
      await failOperation(pool, principal.tenantId, 'provider-payment', input.paymentId, error);
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/capital', async (request, reply) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = capitalRequestSchema.parse(request.body);
    try {
      const entry = service.recordPrefundedWorkingCapital(input);
      const inserted = await pool.query(
        `INSERT INTO agentseal.treasury_capital_entries(id, tenant_id, capital_id, source, network, asset, amount_cents, tx_hash)
         VALUES($1,$2,$3,'prefunded-capital',$4,$5,$6,$7) ON CONFLICT (tenant_id, capital_id) DO NOTHING RETURNING id`,
        [randomUUID(), principal.tenantId, entry.capitalId, input.network, input.asset, input.amountCents, input.txHash ?? null],
      );
      if (inserted.rowCount !== 1) throw new ApiError(409, 'duplicate_capital_id', 'This working capital reference was already recorded.');
      return reply.code(201).send({ capital: entry });
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/allocations', async (request, reply) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = allocationRequestSchema.parse(request.body);
    try {
      const allocation = service.recordEarnedAllocation(input);
      const inserted = await pool.query(
        `INSERT INTO agentseal.treasury_capital_entries(id, tenant_id, capital_id, source, network, asset, amount_cents)
         VALUES($1,$2,$3,'earned',$4,$5,$6) ON CONFLICT (tenant_id, capital_id) DO NOTHING RETURNING id`,
        [randomUUID(), principal.tenantId, allocation.allocationId, input.network, input.asset, input.amountCents],
      );
      if (inserted.rowCount !== 1) throw new ApiError(409, 'duplicate_allocation', 'This earned allocation was already recorded.');
      return reply.code(201).send({ allocation });
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/bridges', async (request, reply) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = bridgeCreateSchema.parse(request.body);
    try {
      const bridge = service.recordBridgeTransfer(input);
      const inserted = await pool.query(
        `INSERT INTO agentseal.treasury_bridges(id, tenant_id, bridge_id, source_network, destination_network, asset, destination_address, expected_amount_cents, status)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING') ON CONFLICT (tenant_id, bridge_id) DO NOTHING RETURNING id`,
        [randomUUID(), principal.tenantId, bridge.bridgeId, bridge.sourceNetwork, bridge.destinationNetwork, bridge.asset, bridge.destinationAddress, bridge.expectedAmountCents],
      );
      if (inserted.rowCount !== 1) throw new ApiError(409, 'duplicate_bridge_id', 'This bridge reference was already recorded.');
      return reply.code(201).send({ bridge });
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/bridges/:bridgeId/reconcile', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    requireTreasuryService(treasuryService);
    const { bridgeId } = z.object({ bridgeId: z.string().min(1).max(200) }).parse(request.params);
    const input = bridgeReconcileSchema.parse(request.body);
    try {
      const client = await pool.connect();
      try {
      await client.query('BEGIN');
      const existing = await client.query(
        'SELECT source_network, destination_network, asset, destination_address, expected_amount_cents, status, actual_amount_cents, destination_credited_cents, tx_hash FROM agentseal.treasury_bridges WHERE tenant_id=$1 AND bridge_id=$2 FOR UPDATE',
        [principal.tenantId, bridgeId],
      );
      const row = existing.rows[0];
      if (!row) throw new ApiError(404, 'bridge_not_found', 'Bridge record was not found for this organization.');
      if (row.status !== 'PENDING') throw new ApiError(409, 'bridge_already_reconciled', 'Only a pending bridge can be reconciled.');
      let actualAmountCents = 0;
      let destinationCreditedCents = 0;
      if (input.status === 'CONFIRMED') {
        const authorization = authorizeBridgeCredit({
          status: input.status,
          expectedRecipient: String(row.destination_address).trim(),
          actualRecipient: input.actualRecipient,
          expectedAsset: String(row.asset),
          actualAsset: input.actualAsset,
          expectedAmountCents: Number(row.expected_amount_cents),
          actualAmountCents: input.actualAmountCents,
          ...(input.txHash ? { txHash: input.txHash } : {}),
        });
        if (!authorization.allowed) throw new ApiError(422, authorization.code, `Bridge reconciliation rejected (${authorization.code}); destination not credited.`);
        actualAmountCents = input.actualAmountCents;
        destinationCreditedCents = input.actualAmountCents;
      }
      const result = await client.query(
        `UPDATE agentseal.treasury_bridges SET actual_amount_cents=$3, destination_credited_cents=$4, status=$5, tx_hash=$6, updated_at=now()
         WHERE tenant_id=$1 AND bridge_id=$2 AND status='PENDING' RETURNING *`,
        [principal.tenantId, bridgeId, actualAmountCents, destinationCreditedCents, input.status, input.txHash ?? null],
      );
      const updated = result.rows[0]!;
      await client.query('COMMIT');
      return { bridge: {
        bridgeId: updated.bridge_id,
        sourceNetwork: updated.source_network,
        destinationNetwork: updated.destination_network,
        asset: updated.asset,
        destinationAddress: String(updated.destination_address).trim(),
        expectedAmountCents: Number(updated.expected_amount_cents),
        actualAmountCents: Number(updated.actual_amount_cents),
        destinationCreditedCents: Number(updated.destination_credited_cents),
        status: updated.status,
        ...(updated.tx_hash ? { txHash: String(updated.tx_hash).trim() } : {}),
        updatedAt: new Date(updated.updated_at).toISOString(),
      } };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      mapTreasuryError(error);
    }
  });
}
