import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  DecodedErc7930Entry,
  EnsLookup,
  EnsLookupOptions,
  EnsPermissionCheckResult,
} from '@agentseal/ens';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError } from '../errors.js';

export interface EnsObserverResolver {
  lookup(name: string, options?: EnsLookupOptions): Promise<EnsLookup>;
  checkUpdatePermission?(input: {
    name: string;
    actor: string;
    keys: string[];
    allowedDelegateKeys?: string[];
  }): Promise<EnsPermissionCheckResult>;
}

export interface ObserverHirePaymentDestination {
  chainId?: number | undefined;
  chain?: string | undefined;
  address?: string | undefined;
  asset?: string | undefined;
}

export interface ObserverHireRecord {
  hireId: string;
  tenantId: string;
  actorUserId: string;
  normalizedName: string;
  address: string;
  endpoint: string;
  paymentDestination: {
    chainId: number | null;
    chain: string;
    address: string | null;
    asset: string;
  };
  ensip25: EnsLookup['ensip25'];
  hiredAt: string;
}

export interface EnsRoutesOptions {
  pool?: Pool;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const evmAddressPattern = /^0x[a-fA-F0-9]{40}$/;

const lookupQuerySchema = z.object({
  registryErc7930: z.string().min(4).max(256).optional(),
  registryChainId: z.coerce.number().int().positive().optional(),
  registryAddress: z.string().regex(evmAddressPattern).optional(),
  agentId: z.string().min(1).max(128).optional(),
  expectedAddress: z.string().regex(evmAddressPattern).optional(),
  actor: z.string().regex(evmAddressPattern).optional(),
});

const hireBodySchema = z.object({
  expectedAddress: z.string().regex(evmAddressPattern).optional(),
  registryErc7930: z.string().min(4).max(256).optional(),
  registryChainId: z.coerce.number().int().positive().optional(),
  registryAddress: z.string().regex(evmAddressPattern).optional(),
  agentId: z.string().min(1).max(128).optional(),
  paymentDestination: z.object({
    chainId: z.number().int().positive().optional(),
    chain: z.string().min(1).max(64).optional(),
    address: z.string().min(1).max(128).optional(),
    asset: z.string().min(1).max(64).optional(),
  }),
}).strict();

const permissionCheckBodySchema = z.object({
  actor: z.string().regex(evmAddressPattern),
  keys: z.array(z.string().min(1).max(255)).min(1).max(20).optional(),
  allowedDelegateKeys: z.array(z.string().min(1).max(255)).max(20).optional(),
}).strict();

async function resolveTenantContext(
  request: FastifyRequest,
  pool?: Pool,
): Promise<{ tenantId: string; userId: string }> {
  if (pool) {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer' || role === 'reviewer')) {
      throw new ApiError(403, 'forbidden', 'Your role does not permit observer hire operations.');
    }
    return { tenantId: principal.tenantId, userId: principal.userId };
  }
  const authorization = request.headers.authorization;
  const match = authorization && /^Bearer ([A-Za-z0-9._~-]{16,512})$/.exec(authorization);
  if (!match?.[1]) {
    throw new ApiError(401, 'unauthorized', 'A valid bearer session is required.');
  }
  const tenantHeader = request.headers['x-tenant-id'];
  if (typeof tenantHeader !== 'string' || !uuidPattern.test(tenantHeader)) {
    throw new ApiError(400, 'invalid_tenant', 'Select a valid tenant with the x-tenant-id header.');
  }
  return { tenantId: tenantHeader, userId: 'session-user' };
}

function parseChainIdFromDestination(dest: ObserverHirePaymentDestination): number | null {
  if (dest.chainId !== undefined) return dest.chainId;
  if (dest.chain) {
    const match = /^eip155:(\d+)$/i.exec(dest.chain.trim());
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

function matchPaymentDestination(
  preferences: DecodedErc7930Entry[],
  dest: ObserverHirePaymentDestination,
  observerAddress: string,
): { chainId: number | null; chain: string; address: string | null; asset: string } | null {
  if (preferences.length === 0) return null;
  const requestedChainId = parseChainIdFromDestination(dest);
  const requestedAddr = dest.address?.trim();

  for (const entry of preferences) {
    if (entry.chainId !== null && requestedChainId !== entry.chainId) {
      continue;
    }
    if (entry.kind === 'token_or_account' && entry.address) {
      if (!requestedAddr || requestedAddr.toLowerCase() !== entry.address.toLowerCase()) {
        continue;
      }
      return {
        chainId: entry.chainId,
        chain: entry.chainName ?? (entry.chainId ? `eip155:${entry.chainId}` : entry.chainType),
        address: entry.address,
        asset: dest.asset?.trim() || entry.address,
      };
    }
    if (entry.kind === 'native_chain') {
      if (
        requestedAddr
        && requestedAddr.toLowerCase() !== 'native'
        && requestedAddr.toLowerCase() !== observerAddress.toLowerCase()
      ) {
        continue;
      }
      return {
        chainId: entry.chainId,
        chain: entry.chainName ?? (entry.chainId ? `eip155:${entry.chainId}` : entry.chainType),
        address: requestedAddr && requestedAddr.toLowerCase() !== 'native' ? requestedAddr : null,
        asset: dest.asset?.trim() || 'native',
      };
    }
  }
  return null;
}

export function registerEnsRoutes(
  app: FastifyInstance,
  resolver?: EnsObserverResolver,
  options?: EnsRoutesOptions,
): void {
  const hiresByTenant = new Map<string, ObserverHireRecord[]>();

  app.get('/v1/observer-hires', async (request) => {
    const context = await resolveTenantContext(request, options?.pool);
    if (options?.pool) {
      const result = await options.pool.query(
        `SELECT id, tenant_id, actor_user_id, normalized_name, address, endpoint, payment_destination, ensip25, hired_at
           FROM agentseal.observer_hires
          WHERE tenant_id = $1
          ORDER BY hired_at DESC
          LIMIT 50`,
        [context.tenantId],
      );
      return {
        hires: result.rows.map((row) => ({
          hireId: row.id as string,
          tenantId: row.tenant_id as string,
          actorUserId: row.actor_user_id as string,
          normalizedName: row.normalized_name as string,
          address: row.address as string,
          endpoint: row.endpoint as string,
          paymentDestination: row.payment_destination as ObserverHireRecord['paymentDestination'],
          ensip25: row.ensip25 as EnsLookup['ensip25'],
          hiredAt: new Date(row.hired_at as string | Date).toISOString(),
        })),
      };
    }
    return { hires: hiresByTenant.get(context.tenantId) ?? [] };
  });

  app.get('/v1/observers/:name', async (request) => {
    if (!resolver) {
      throw new ApiError(503, 'ens_unavailable', 'ENS resolution is not configured. No observer identity is verified.');
    }
    const { name } = z.object({ name: z.string().min(3).max(255) }).parse(request.params);
    const query = lookupQuerySchema.parse(request.query ?? {});
    const lookupOptions: EnsLookupOptions = {
      ...(query.registryErc7930 ? { registryErc7930: query.registryErc7930 } : {}),
      ...(query.registryChainId !== undefined ? { registryChainId: query.registryChainId } : {}),
      ...(query.registryAddress ? { registryAddress: query.registryAddress } : {}),
      ...(query.agentId ? { agentId: query.agentId } : {}),
      ...(query.expectedAddress ? { expectedAddress: query.expectedAddress } : {}),
      ...(query.actor ? { actor: query.actor } : {}),
    };
    return { observer: await resolver.lookup(name, lookupOptions) };
  });

  app.post('/v1/observers/:name/permissions/check', async (request) => {
    if (!resolver) {
      throw new ApiError(503, 'ens_unavailable', 'ENS resolution is not configured. No observer identity is verified.');
    }
    if (!resolver.checkUpdatePermission) {
      throw new ApiError(501, 'ens_permissions_unavailable', 'ENS permission checker is not configured.');
    }
    const { name } = z.object({ name: z.string().min(3).max(255) }).parse(request.params);
    const body = permissionCheckBodySchema.parse(request.body);
    const permission = await resolver.checkUpdatePermission({
      name,
      actor: body.actor,
      keys: body.keys ?? ['agent-context', 'agent-endpoint[web]', 'payment-preference'],
      ...(body.allowedDelegateKeys ? { allowedDelegateKeys: body.allowedDelegateKeys } : {}),
    });
    return { permission };
  });

  app.post('/v1/observers/:name/hire', async (request, reply) => {
    if (!resolver) {
      throw new ApiError(503, 'ens_unavailable', 'ENS resolution is not configured. No observer identity is verified.');
    }
    const context = await resolveTenantContext(request, options?.pool);
    const { name } = z.object({ name: z.string().min(3).max(255) }).parse(request.params);
    const body = hireBodySchema.parse(request.body);

    const lookup = await resolver.lookup(name, {
      ...(body.registryErc7930 ? { registryErc7930: body.registryErc7930 } : {}),
      ...(body.registryChainId !== undefined ? { registryChainId: body.registryChainId } : {}),
      ...(body.registryAddress ? { registryAddress: body.registryAddress } : {}),
      ...(body.agentId ? { agentId: body.agentId } : {}),
      ...(body.expectedAddress ? { expectedAddress: body.expectedAddress } : {}),
    });

    if (!lookup.normalizedName) {
      throw new ApiError(422, 'invalid_observer_name', 'The ENS name could not be normalized.');
    }
    if (
      lookup.reasons.includes('address_mismatch')
      || (body.expectedAddress && lookup.address?.toLowerCase() !== body.expectedAddress.toLowerCase())
    ) {
      throw new ApiError(409, 'observer_identity_mismatch', 'The resolved ENS address does not match the expected observer identity.');
    }
    if (!lookup.verified || !lookup.address || !lookup.endpoint) {
      throw new ApiError(422, 'observer_unverified', 'Observer ENS identity is not verified and cannot be hired.');
    }

    const matchedDestination = matchPaymentDestination(
      lookup.paymentPreferences ?? [],
      body.paymentDestination,
      lookup.address,
    );
    if (!matchedDestination) {
      throw new ApiError(
        422,
        'payment_destination_mismatch',
        'Requested payment destination does not match the observer ENSIP-31 payment-preference entries.',
      );
    }

    const hire: ObserverHireRecord = {
      hireId: randomUUID(),
      tenantId: context.tenantId,
      actorUserId: context.userId,
      normalizedName: lookup.normalizedName,
      address: lookup.address,
      endpoint: lookup.endpoint,
      paymentDestination: matchedDestination,
      ensip25: lookup.ensip25,
      hiredAt: new Date().toISOString(),
    };

    if (options?.pool) {
      await options.pool.query(
        `INSERT INTO agentseal.observer_hires(
           id, tenant_id, actor_user_id, normalized_name, address, endpoint, payment_destination, ensip25, hired_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
        [
          hire.hireId,
          hire.tenantId,
          hire.actorUserId,
          hire.normalizedName,
          hire.address,
          hire.endpoint,
          JSON.stringify(hire.paymentDestination),
          JSON.stringify(hire.ensip25),
          hire.hiredAt,
        ],
      );
    } else {
      const current = hiresByTenant.get(context.tenantId) ?? [];
      current.unshift(hire);
      hiresByTenant.set(context.tenantId, current);
    }

    return reply.code(201).send({ hire });
  });
}
