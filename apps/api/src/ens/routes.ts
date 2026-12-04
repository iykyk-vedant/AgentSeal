import { z } from 'zod';
import type { EnsLookup } from '@agentseal/ens';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
export interface EnsObserverResolver { lookup(name: string): Promise<EnsLookup> }
export function registerEnsRoutes(app: FastifyInstance, resolver?: EnsObserverResolver): void {
  app.get('/v1/observers/:name', async (request) => {
    if (!resolver) throw new ApiError(503,'ens_unavailable','ENS resolution is not configured. No observer identity is verified.');
    const { name } = z.object({ name: z.string().min(3).max(255) }).parse(request.params);
    return { observer: await resolver.lookup(name) };
  });
}
