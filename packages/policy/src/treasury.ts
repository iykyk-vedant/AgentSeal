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
