export interface OperatingSpendRequest {
  source: 'earned' | 'prefunded-capital';
  network: string;
  token: string;
  recipient: string;
  amountCents: number;
  cumulativeCents: number;
  budgetCents: number;
  allowedNetworks: string[];
  allowedTokens: string[];
  allowedRecipients: string[];
  paymentId: string;
  seenPaymentIds: string[];
}
export type AuthorizationResult = { allowed: true } | { allowed: false; code: string };
export function authorizeOperatingSpend(input: OperatingSpendRequest): AuthorizationResult {
  if (!input.paymentId || input.paymentId.length > 200 || input.seenPaymentIds.includes(input.paymentId)) return { allowed: false, code: 'duplicate_payment' };
  if (!input.allowedNetworks.includes(input.network)) return { allowed: false, code: 'network_not_allowed' };
  if (!input.allowedTokens.includes(input.token)) return { allowed: false, code: 'token_not_allowed' };
  if (!input.allowedRecipients.includes(input.recipient)) return { allowed: false, code: 'recipient_not_allowed' };
  for (const amount of [input.amountCents,input.cumulativeCents,input.budgetCents]) if (!Number.isSafeInteger(amount) || amount < 0) return { allowed: false, code: 'invalid_amount' };
  if (input.amountCents === 0) return { allowed: false, code: 'invalid_amount' };
  if (input.cumulativeCents + input.amountCents > input.budgetCents) return { allowed: false, code: 'budget_exceeded' };
  if (input.source !== 'earned' && input.source !== 'prefunded-capital') return { allowed: false, code: 'funding_source_invalid' };
  return { allowed: true };
}
export function validateSwapQuote(input: { issuedAt: number; expiresAt: number; expectedOutput: bigint; minimumOutput: bigint; now: number; maxSlippageBps: number }): AuthorizationResult {
  if (!Number.isSafeInteger(input.issuedAt) || !Number.isSafeInteger(input.expiresAt) || !Number.isSafeInteger(input.now) || input.issuedAt > input.now || input.expiresAt <= input.now) return { allowed: false, code: 'quote_expired_or_invalid' };
  if (input.expectedOutput <= 0n || input.minimumOutput <= 0n || input.minimumOutput > input.expectedOutput || !Number.isInteger(input.maxSlippageBps) || input.maxSlippageBps < 0 || input.maxSlippageBps > 10_000) return { allowed: false, code: 'quote_bounds_invalid' };
  const slippageBps = ((input.expectedOutput - input.minimumOutput) * 10_000n) / input.expectedOutput;
  if (slippageBps > BigInt(input.maxSlippageBps)) return { allowed: false, code: 'slippage_exceeded' };
  return { allowed: true };
}
export function classifyOperatingFunds(input: { source: 'earned' | 'prefunded-capital'; amountMinor: number }): { earnedRevenue: number; operatingCapital: number } {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0) throw new Error('Invalid operating funds amount.');
  return input.source === 'earned'
    ? { earnedRevenue: input.amountMinor, operatingCapital: 0 }
    : { earnedRevenue: 0, operatingCapital: input.amountMinor };
}

export type BridgeStatus = 'PENDING' | 'CONFIRMED' | 'FAILED';

export interface SwapExecutionPolicyInput {
  chainId: number;
  allowedChainIds: number[];
  tokenIn: string;
  tokenOut: string;
  allowedTokens: string[];
  amountIn: bigint;
  balance: bigint;
  allowance: bigint;
  requiresApproval: boolean;
  recipient: string;
  allowedRecipients: string[];
  targetContract: string;
  allowedContracts: string[];
  issuedAt: number;
  expiresAt: number;
  now: number;
  expectedOutput: bigint;
  minimumOutput: bigint;
  maxSlippageBps: number;
  source: 'earned' | 'prefunded-capital';
  amountCents: number;
  cumulativeCents: number;
  budgetCents: number;
  paymentId: string;
  seenPaymentIds: string[];
  network: string;
  allowedNetworks: string[];
}

const evmAddressPattern = /^0x[a-fA-F0-9]{40}$/;
const txHashPattern = /^0x[a-fA-F0-9]{64}$/;

export function matchesPolicyIdentifier(allowed: string[], candidate: string): boolean {
  if (allowed.includes(candidate)) return true;
  if (!evmAddressPattern.test(candidate)) return false;
  const lower = candidate.toLowerCase();
  return allowed.some((entry) => evmAddressPattern.test(entry) && entry.toLowerCase() === lower);
}

export function authorizeSwapExecution(input: SwapExecutionPolicyInput): AuthorizationResult {
  if (!Number.isSafeInteger(input.chainId) || !input.allowedChainIds.includes(input.chainId)) {
    return { allowed: false, code: 'chain_not_allowed' };
  }
  if (!matchesPolicyIdentifier(input.allowedTokens, input.tokenIn) || !matchesPolicyIdentifier(input.allowedTokens, input.tokenOut)) {
    return { allowed: false, code: 'token_not_allowed' };
  }
  if (input.tokenIn.toLowerCase() === input.tokenOut.toLowerCase()) {
    return { allowed: false, code: 'identical_swap_tokens' };
  }
  if (!matchesPolicyIdentifier(input.allowedContracts, input.targetContract)) {
    return { allowed: false, code: 'contract_not_allowed' };
  }
  const normalizedRecipient = input.allowedRecipients.find((r) => matchesPolicyIdentifier([r], input.recipient)) ?? input.recipient;
  const normalizedToken = input.allowedTokens.find((t) => matchesPolicyIdentifier([t], input.tokenIn)) ?? input.tokenIn;
  const spendAuth = authorizeOperatingSpend({
    source: input.source,
    network: input.network,
    token: normalizedToken,
    recipient: normalizedRecipient,
    amountCents: input.amountCents,
    cumulativeCents: input.cumulativeCents,
    budgetCents: input.budgetCents,
    allowedNetworks: input.allowedNetworks,
    allowedTokens: input.allowedTokens,
    allowedRecipients: input.allowedRecipients,
    paymentId: input.paymentId,
    seenPaymentIds: input.seenPaymentIds,
  });
  if (!spendAuth.allowed) return spendAuth;

  const quoteAuth = validateSwapQuote({
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    expectedOutput: input.expectedOutput,
    minimumOutput: input.minimumOutput,
    now: input.now,
    maxSlippageBps: input.maxSlippageBps,
  });
  if (!quoteAuth.allowed) return quoteAuth;

  if (input.amountIn <= 0n) return { allowed: false, code: 'invalid_amount' };
  if (input.balance < input.amountIn) return { allowed: false, code: 'insufficient_balance' };
  if (!input.requiresApproval && input.allowance < input.amountIn) return { allowed: false, code: 'insufficient_allowance' };
  return { allowed: true };
}

export function authorizeBridgeCredit(input: {
  status: BridgeStatus;
  expectedRecipient: string;
  actualRecipient: string;
  expectedAsset: string;
  actualAsset: string;
  expectedAmountCents: number;
  actualAmountCents: number;
  txHash?: string;
}): AuthorizationResult {
  if (input.status === 'PENDING') return { allowed: false, code: 'bridge_pending' };
  if (input.status !== 'CONFIRMED') return { allowed: false, code: 'bridge_failed' };
  if (!input.txHash || !txHashPattern.test(input.txHash)) return { allowed: false, code: 'bridge_receipt_missing' };
  if (!evmAddressPattern.test(input.expectedRecipient) || input.expectedRecipient.toLowerCase() !== input.actualRecipient.toLowerCase()) {
    return { allowed: false, code: 'bridge_recipient_mismatch' };
  }
  if (!input.expectedAsset || input.expectedAsset.toLowerCase() !== input.actualAsset.toLowerCase()) {
    return { allowed: false, code: 'bridge_asset_mismatch' };
  }
  if (!Number.isSafeInteger(input.actualAmountCents) || input.actualAmountCents <= 0 || input.actualAmountCents !== input.expectedAmountCents) {
    return { allowed: false, code: 'bridge_amount_mismatch' };
  }
  return { allowed: true };
}

export interface OperatingLedgerEntry {
  source: 'earned' | 'prefunded-capital';
  kind: 'allocation' | 'capital_topup' | 'swap' | 'provider_payment' | 'fee';
  amountCents: number;
  feeCents?: number;
}

export function summarizeOperatingLedger(entries: OperatingLedgerEntry[]): {
  earnedRevenueCents: number;
  prefundedWorkingCapitalCents: number;
  providerExpensesCents: number;
  swapPrincipalCents: number;
  feesCents: number;
  netOperatingPositionCents: number;
} {
  let earnedRevenueCents = 0;
  let prefundedWorkingCapitalCents = 0;
  let providerExpensesCents = 0;
  let swapPrincipalCents = 0;
  let feesCents = 0;

  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.amountCents) || entry.amountCents < 0) {
      throw new Error('Invalid operating ledger entry amount.');
    }
    const fee = entry.feeCents ?? 0;
    if (!Number.isSafeInteger(fee) || fee < 0) {
      throw new Error('Invalid operating ledger fee amount.');
    }
    feesCents += fee;

    if (entry.kind === 'allocation') {
      const classified = classifyOperatingFunds({ source: entry.source, amountMinor: entry.amountCents });
      earnedRevenueCents += classified.earnedRevenue;
      prefundedWorkingCapitalCents += classified.operatingCapital;
    } else if (entry.kind === 'capital_topup') {
      // Prefunded working capital is strictly never earned revenue.
      prefundedWorkingCapitalCents += entry.amountCents;
    } else if (entry.kind === 'swap') {
      swapPrincipalCents += entry.amountCents;
    } else if (entry.kind === 'provider_payment') {
      providerExpensesCents += entry.amountCents;
    } else if (entry.kind === 'fee') {
      feesCents += entry.amountCents;
    }
  }

  return {
    earnedRevenueCents,
    prefundedWorkingCapitalCents,
    providerExpensesCents,
    swapPrincipalCents,
    feesCents,
    netOperatingPositionCents: earnedRevenueCents - providerExpensesCents - feesCents,
  };
}
