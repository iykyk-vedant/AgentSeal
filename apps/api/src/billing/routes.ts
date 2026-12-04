import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { VerifiedDeposit } from '@agentseal/billing/service';
import { getWalletSummary, recordVerifiedDeposit } from '@agentseal/billing/service';
import { authenticate } from '../auth/service.js';
import { ApiError } from '../errors.js';

export interface DepositVerifier {
  verify(input:{tenantId:string;network:string;transactionId:string}):Promise<VerifiedDeposit|null>;
}

const depositRequest=z.object({network:z.string().min(1).max(40),transactionId:z.string().min(1).max(200)}).strict();

export function registerBillingRoutes(app:FastifyInstance,pool:Pool,depositVerifier?:DepositVerifier):void {
  app.get('/v1/wallet',async(request)=>{
    const principal=await authenticate(request,pool);
    return {wallet:await getWalletSummary(principal.tenantId,pool)};
  });

  app.post('/v1/deposits/verify',async(request,reply)=>{
    const principal=await authenticate(request,pool);
    if(!principal.roles.includes('owner')) throw new ApiError(403,'owner_required','Only an organization owner can verify a deposit.');
    const input=depositRequest.parse(request.body);
    if(!depositVerifier) throw new ApiError(503,'deposit_verifier_unavailable','Payment receipt verification is not configured yet. No credits were added.');
    let receipt:VerifiedDeposit|null;
    try { receipt=await depositVerifier.verify({tenantId:principal.tenantId,network:input.network,transactionId:input.transactionId}); }
    catch { throw new ApiError(502,'deposit_verification_failed','The payment receipt could not be verified. No credits were added.'); }
    if(!receipt) throw new ApiError(422,'deposit_unverified','The payment receipt is not verified for this organization. No credits were added.');
    if(receipt.network!==input.network || receipt.transactionId!==input.transactionId) throw new ApiError(502,'invalid_deposit_receipt','The payment verifier returned a different receipt.');
    const result=await recordVerifiedDeposit(principal.tenantId,receipt,pool);
    return reply.code(result.duplicate?200:201).send({deposit:result.deposit,duplicate:result.duplicate,wallet:await getWalletSummary(principal.tenantId,pool)});
  });
}
