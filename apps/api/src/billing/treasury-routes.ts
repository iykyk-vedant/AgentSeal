import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import {
  UniswapTreasuryError,
  type UniswapTreasuryService,
} from '@agentseal/billing/uniswap';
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
    return { reconciliation: service.getReconciliation() };
  });

  app.post('/v1/treasury/quote', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = quoteRequestSchema.parse(request.body);
    try {
      const quote = await service.requestQuote(input);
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
    try {
      const swap = await service.executeSwap(input);
      return {
        swap: {
          ...swap,
          outputDelta: swap.outputDelta.toString(),
        },
      };
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/provider-pay', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const input = providerPayRequestSchema.parse(request.body);
    try {
      const payment = await service.payProviderInvoice(input);
      return { payment };
    } catch (error) {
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
      return reply.code(201).send({ bridge });
    } catch (error) {
      mapTreasuryError(error);
    }
  });

  app.post('/v1/treasury/bridges/:bridgeId/reconcile', async (request) => {
    const principal = await authenticate(request, pool);
    assertTreasuryOperator(principal);
    const service = requireTreasuryService(treasuryService);
    const { bridgeId } = z.object({ bridgeId: z.string().min(1).max(200) }).parse(request.params);
    const input = bridgeReconcileSchema.parse(request.body);
    try {
      const bridge = service.reconcileBridgeTransfer({ bridgeId, ...input });
      return { bridge };
    } catch (error) {
      mapTreasuryError(error);
    }
  });
}
