import { createHash } from 'node:crypto';
import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenId,
  TopicMessageSubmitTransaction,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import type { HederaNetwork } from './deposit.js';

const MIRROR_NODES: Record<HederaNetwork, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};

const HASHSCAN_BASE: Record<HederaNetwork, string> = {
  testnet: 'https://hashscan.io/testnet',
  mainnet: 'https://hashscan.io/mainnet',
};

const ACCOUNT_PATTERN = /^(?:\d+\.){2}\d+$/;
const TOPIC_PATTERN = /^0\.0\.[1-9]\d{0,9}$/;
const MAX_CENTS = 100_000_000;
const TINYBARS_PER_HBAR = 100_000_000n;

function isValidAccountId(value: string): boolean {
  return ACCOUNT_PATTERN.test(value);
}

function mirrorTransactionPathId(transactionId: string): string | undefined {
  const match = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/.exec(transactionId);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

function canonicalTxId(value: string): string | undefined {
  const match = /^(\d+\.\d+\.\d+)[-@](\d+)[.-](\d{1,9})(?:-\d+)?$/.exec(value);
  return match ? `${match[1]}@${match[2]}.${match[3]}` : undefined;
}

function parseConsensusIso(timestamp: string): string | null {
  const match = /^(\d+)\.(\d{1,9})$/.exec(timestamp);
  if (!match || !match[1] || !match[2]) return null;
  const millis = Number(match[1]) * 1000 + Number((match[2] + '000').slice(0, 3));
  const date = new Date(millis);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parsePositiveBigInt(value: bigint | string | number): bigint | null {
  if (typeof value === 'bigint') return value > 0n ? value : null;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = BigInt(value);
    return parsed > 0n ? parsed : null;
  }
  return null;
}

function redactSecret(text: string, sentinel?: string): string {
  let clean = text;
  if (sentinel && sentinel.length > 0) clean = clean.split(sentinel).join('[REDACTED]');
  return clean.replace(/-----BEGIN[^-]+PRIVATE KEY-----[\s\S]*?-----END[^-]+PRIVATE KEY-----/g, '[REDACTED_KEY]');
}

/** Canonical HashScan URL for a Hedera transaction ID. */
export function hashScanTransactionUrl(network: HederaNetwork, transactionId: string): string {
  return `${HASHSCAN_BASE[network]}/transaction/${encodeURIComponent(transactionId)}`;
}

/** Canonical HashScan URL for a Hedera Consensus Service topic. */
export function hashScanTopicUrl(network: HederaNetwork, topicId: string): string {
  return `${HASHSCAN_BASE[network]}/topic/${encodeURIComponent(topicId)}`;
}

/** Canonical HashScan URL for a Hedera account ID. */
export function hashScanAccountUrl(network: HederaNetwork, accountId: string): string {
  return `${HASHSCAN_BASE[network]}/account/${encodeURIComponent(accountId)}`;
}

export type AcceptedDepositAsset =
  | { kind: 'HBAR'; tinybarsPerCent: bigint | number }
  | { kind: 'HTS'; tokenId: string; decimals: number };

export interface HederaPaymentVerifierOptions {
  network: HederaNetwork;
  mirrorNodeBaseUrl: string;
  recipientsByTenant: Record<string, string>;
  acceptedAssets: AcceptedDepositAsset[];
  disallowedPayerAccounts?: string[];
  fetcher?: typeof fetch;
}

export interface VerifiedExternalPayment {
  network: HederaNetwork;
  asset: string;
  transactionId: string;
  recipient: string;
  payerAccountId: string;
  amountAtomic: string;
  amountCents: number;
  networkFeeTinybars: string;
  consensusTimestamp: string;
  verifiedAt: string;
  hashScanUrl: string;
}

export type PaymentVerificationResult =
  | { verified: true; receipt: VerifiedExternalPayment }
  | { verified: false; code: string; reason: string };

interface MirrorAccountTransfer {
  account?: string;
  amount?: number;
}

interface MirrorTokenTransfer {
  token_id?: string;
  account?: string;
  amount?: number;
}

interface MirrorTxRecord {
  transaction_id?: string;
  consensus_timestamp?: string;
  result?: string;
  charged_tx_fee?: number;
  transfers?: MirrorAccountTransfer[];
  token_transfers?: MirrorTokenTransfer[];
}

interface MirrorTxLookupResponse {
  transactions?: MirrorTxRecord[];
}

/**
 * Verifies external customer HBAR and HTS payments via Hedera Mirror Node,
 * enforcing exact tenant recipient matching and rejecting builder self-payments.
 */
export function createHederaPaymentVerifier(options: HederaPaymentVerifierOptions): {
  verifyDetailed(input: { tenantId: string; network: string; transactionId: string; asset?: string }): Promise<PaymentVerificationResult>;
  verify(input: { tenantId: string; network: string; transactionId: string; asset?: string }): Promise<VerifiedExternalPayment | null>;
} {
  const expectedUrl = MIRROR_NODES[options.network];
  if (options.mirrorNodeBaseUrl.replace(/\/$/, '') !== expectedUrl) {
    throw new Error('Hedera verifier Mirror Node base URL does not match the selected network.');
  }
  if (!options.acceptedAssets.length) {
    throw new Error('At least one accepted payment asset must be configured.');
  }
  for (const recipient of Object.values(options.recipientsByTenant)) {
    if (!isValidAccountId(recipient)) throw new Error('Hedera deposit recipient configuration is invalid.');
  }
  for (const asset of options.acceptedAssets) {
    if (asset.kind === 'HBAR') {
      const rate = parsePositiveBigInt(asset.tinybarsPerCent);
      if (!rate) throw new Error('HBAR tinybarsPerCent conversion rate must be a positive integer.');
    } else {
      if (!isValidAccountId(asset.tokenId) || !Number.isInteger(asset.decimals) || asset.decimals < 2 || asset.decimals > 18) {
        throw new Error('HTS token ID or decimals configuration is invalid.');
      }
    }
  }
  const disallowedPayers = new Set(options.disallowedPayerAccounts ?? []);
  for (const payer of disallowedPayers) {
    if (!isValidAccountId(payer)) throw new Error('Disallowed payer account configuration is invalid.');
  }
  const fetcher = options.fetcher ?? fetch;

  async function verifyDetailed(input: {
    tenantId: string;
    network: string;
    transactionId: string;
    asset?: string;
  }): Promise<PaymentVerificationResult> {
    if (input.network !== options.network) {
      return { verified: false, code: 'wrong_network', reason: 'Transaction network does not match configured Hedera network.' };
    }
    const recipient = options.recipientsByTenant[input.tenantId];
    if (!recipient) {
      return { verified: false, code: 'recipient_not_configured', reason: 'No Hedera deposit recipient is configured for this organization.' };
    }
    const pathId = mirrorTransactionPathId(input.transactionId);
    if (!pathId) {
      return { verified: false, code: 'invalid_transaction_id', reason: 'Transaction ID format is invalid.' };
    }
    const targetAssets = input.asset
      ? options.acceptedAssets.filter((item) => (item.kind === 'HBAR' ? 'HBAR' : item.tokenId) === input.asset)
      : options.acceptedAssets;
    if (!targetAssets.length) {
      return { verified: false, code: 'asset_not_allowed', reason: 'Requested payment asset is not accepted.' };
    }

    let response: Response;
    try {
      response = await fetcher(`${expectedUrl}/api/v1/transactions/${encodeURIComponent(pathId)}`, {
        signal: AbortSignal.timeout(10_000),
        headers: { accept: 'application/json' },
      });
    } catch {
      return { verified: false, code: 'mirror_lookup_failed', reason: 'Hedera Mirror Node request failed.' };
    }
    if (!response.ok) {
      return { verified: false, code: 'mirror_lookup_failed', reason: `Mirror Node returned HTTP ${response.status}.` };
    }

    let body: MirrorTxLookupResponse;
    try {
      body = (await response.json()) as MirrorTxLookupResponse;
    } catch {
      return { verified: false, code: 'mirror_response_invalid', reason: 'Mirror Node returned invalid JSON.' };
    }

    const matching = (body.transactions ?? []).filter((tx) => canonicalTxId(tx.transaction_id ?? '') === input.transactionId);
    if (matching.length !== 1) {
      return { verified: false, code: 'transaction_not_found', reason: 'Exact transaction ID was not found on Mirror Node.' };
    }
    const tx = matching[0]!;
    if (tx.result !== 'SUCCESS') {
      return { verified: false, code: 'failed_transaction', reason: `Hedera transaction result was ${tx.result ?? 'UNKNOWN'}.` };
    }
    const consensusTimestamp = tx.consensus_timestamp ?? '';
    const verifiedAt = parseConsensusIso(consensusTimestamp);
    if (!verifiedAt) {
      return { verified: false, code: 'invalid_consensus_timestamp', reason: 'Consensus timestamp is missing or malformed.' };
    }
    const feeTinybars = Number.isSafeInteger(tx.charged_tx_fee) && (tx.charged_tx_fee ?? 0) >= 0
      ? String(tx.charged_tx_fee)
      : '0';

    for (const assetConfig of targetAssets) {
      if (assetConfig.kind === 'HBAR') {
        const transfers = (tx.transfers ?? []).filter((t) => typeof t.account === 'string' && Number.isSafeInteger(t.amount));
        const incoming = transfers.filter((t) => t.account === recipient && Number(t.amount) > 0);
        const outgoing = transfers.filter((t) => t.account !== recipient && Number(t.amount) < 0);
        if (incoming.length === 1 && outgoing.length >= 1) {
          const selfPayer = outgoing.find((t) => disallowedPayers.has(t.account!));
          if (selfPayer) {
            return {
              verified: false,
              code: 'builder_self_payment_not_eligible',
              reason: `Outgoing payer ${selfPayer.account} belongs to an internal/builder account and is not an external customer.`,
            };
          }
          const atomic = BigInt(incoming[0]!.amount!);
          const rate = BigInt(assetConfig.tinybarsPerCent);
          if (atomic <= 0n || atomic % rate !== 0n) {
            return { verified: false, code: 'invalid_amount', reason: 'HBAR transfer does not convert cleanly to whole USD cents.' };
          }
          const centsBig = atomic / rate;
          const amountCents = Number(centsBig);
          if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CENTS) {
            return { verified: false, code: 'invalid_amount', reason: 'Converted USD cent amount is out of range.' };
          }
          return {
            verified: true,
            receipt: {
              network: options.network,
              asset: 'HBAR',
              transactionId: input.transactionId,
              recipient,
              payerAccountId: outgoing[0]!.account!,
              amountAtomic: atomic.toString(),
              amountCents,
              networkFeeTinybars: feeTinybars,
              consensusTimestamp,
              verifiedAt,
              hashScanUrl: hashScanTransactionUrl(options.network, input.transactionId),
            },
          };
        }
      } else {
        const tokenTransfers = (tx.token_transfers ?? []).filter(
          (t) => t.token_id === assetConfig.tokenId && typeof t.account === 'string' && Number.isSafeInteger(t.amount),
        );
        const incoming = tokenTransfers.filter((t) => t.account === recipient && Number(t.amount) > 0);
        const outgoing = tokenTransfers.filter((t) => t.account !== recipient && Number(t.amount) < 0);
        if (incoming.length === 1 && outgoing.length >= 1) {
          const selfPayer = outgoing.find((t) => disallowedPayers.has(t.account!));
          if (selfPayer) {
            return {
              verified: false,
              code: 'builder_self_payment_not_eligible',
              reason: `Outgoing token payer ${selfPayer.account} belongs to an internal/builder account and is not an external customer.`,
            };
          }
          const atomic = BigInt(incoming[0]!.amount!);
          const unitsPerCent = 10n ** BigInt(assetConfig.decimals - 2);
          if (atomic <= 0n || atomic % unitsPerCent !== 0n) {
            return { verified: false, code: 'invalid_amount', reason: 'HTS token transfer does not convert cleanly to whole USD cents.' };
          }
          const centsBig = atomic / unitsPerCent;
          const amountCents = Number(centsBig);
          if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CENTS) {
            return { verified: false, code: 'invalid_amount', reason: 'Converted USD cent amount is out of range.' };
          }
          return {
            verified: true,
            receipt: {
              network: options.network,
              asset: assetConfig.tokenId,
              transactionId: input.transactionId,
              recipient,
              payerAccountId: outgoing[0]!.account!,
              amountAtomic: atomic.toString(),
              amountCents,
              networkFeeTinybars: feeTinybars,
              consensusTimestamp,
              verifiedAt,
              hashScanUrl: hashScanTransactionUrl(options.network, input.transactionId),
            },
          };
        }
      }
    }

    return {
      verified: false,
      code: 'wrong_recipient_or_asset',
      reason: 'Transaction does not contain a matching incoming payment to the configured tenant recipient.',
    };
  }

  return {
    verifyDetailed,
    async verify(input) {
      const outcome = await verifyDetailed(input);
      return outcome.verified ? outcome.receipt : null;
    },
  };
}

export interface NativeTransferPolicy {
  network: HederaNetwork;
  observerAccountId: string;
  treasuryAccountId?: string;
  allowedRecipients: string[];
  allowedAssets: string[];
  perTxCapCents: number;
  dailyBudgetCapCents: number;
  perTxCapTinybars?: bigint;
  /** Conservative upper bound of atomic units per USD cent for each allowed asset. */
  maxAtomicPerCentByAsset: Record<string, bigint>;
  maxAllocationRatioBps?: number;
}

export interface NativeTransferRequest {
  paymentId: string;
  network: HederaNetwork;
  recipient: string;
  asset: string;
  amountAtomic: bigint | string | number;
  amountCents: number;
  fundingSource: 'earned' | 'working-capital' | string;
  purpose: string;
  providerId: string;
  memo?: string;
}

export interface LedgerBalancesForGuard {
  earnedRevenueCents: number;
  earnedSpentCents: number;
  workingCapitalFundedCents: number;
  workingCapitalSpentCents: number;
  customerLiabilityCents: number;
  dailySpentCents: number;
  seenPaymentIds: string[];
}

export type TransferGuardDecision =
  | { allowed: true; amountAtomic: bigint }
  | { allowed: false; code: string; reason: string };

/**
 * Pure pre-broadcast policy guard ensuring recipient allowlist, asset allowlist,
 * per-tx/daily caps, idempotency, and zero use of customer liabilities.
 */
export function evaluateNativeTransferGuard(
  request: NativeTransferRequest,
  policy: NativeTransferPolicy,
  ledger: LedgerBalancesForGuard,
): TransferGuardDecision {
  if (!isValidAccountId(policy.observerAccountId)) {
    return { allowed: false, code: 'invalid_policy', reason: 'Observer account ID is invalid.' };
  }
  if (policy.treasuryAccountId && policy.treasuryAccountId === policy.observerAccountId) {
    return {
      allowed: false,
      code: 'treasury_isolation_violation',
      reason: 'Observer operating account must be isolated from customer-liability treasury account.',
    };
  }
  if (!Number.isSafeInteger(policy.perTxCapCents) || policy.perTxCapCents <= 0 || !Number.isSafeInteger(policy.dailyBudgetCapCents) || policy.dailyBudgetCapCents <= 0) {
    return { allowed: false, code: 'invalid_policy', reason: 'Transfer budget caps must be positive integers.' };
  }
  if (!request.paymentId || request.paymentId.length > 128 || ledger.seenPaymentIds.includes(request.paymentId)) {
    return { allowed: false, code: 'duplicate_payment', reason: 'Payment ID is missing, oversized, or already used.' };
  }
  if (request.network !== policy.network) {
    return { allowed: false, code: 'network_not_allowed', reason: 'Requested network does not match signer policy.' };
  }
  if (!isValidAccountId(request.recipient) || request.recipient === policy.observerAccountId || request.recipient === policy.treasuryAccountId) {
    return { allowed: false, code: 'recipient_not_allowed', reason: 'Recipient cannot be an internal observer or treasury account.' };
  }
  if (!policy.allowedRecipients.includes(request.recipient)) {
    return { allowed: false, code: 'recipient_not_allowed', reason: 'Recipient account is not on the approved provider allowlist.' };
  }
  if (!policy.allowedAssets.includes(request.asset)) {
    return { allowed: false, code: 'asset_not_allowed', reason: 'Asset is not on the approved native operating asset allowlist.' };
  }
  const maxAtomicPerCent = policy.maxAtomicPerCentByAsset[request.asset];
  if (typeof maxAtomicPerCent !== 'bigint' || maxAtomicPerCent <= 0n) {
    return { allowed: false, code: 'invalid_policy', reason: 'Asset atomic-to-cent safety bound is not configured.' };
  }
  if (!Number.isSafeInteger(request.amountCents) || request.amountCents <= 0 || request.amountCents > MAX_CENTS) {
    return { allowed: false, code: 'invalid_amount', reason: 'Transfer USD cent amount must be a positive safe integer.' };
  }
  const atomic = parsePositiveBigInt(request.amountAtomic);
  if (!atomic) {
    return { allowed: false, code: 'invalid_amount', reason: 'Transfer atomic unit amount must be a positive integer.' };
  }
  if (request.amountCents > policy.perTxCapCents) {
    return { allowed: false, code: 'per_tx_cap_exceeded', reason: 'Transfer exceeds the per-transaction USD cent cap.' };
  }
  if (atomic > BigInt(request.amountCents) * maxAtomicPerCent) {
    return { allowed: false, code: 'amount_conversion_mismatch', reason: 'Atomic amount exceeds the configured maximum for the declared USD amount.' };
  }
  if (request.asset === 'HBAR' && policy.perTxCapTinybars !== undefined && atomic > policy.perTxCapTinybars) {
    return { allowed: false, code: 'per_tx_atomic_cap_exceeded', reason: 'HBAR transfer exceeds the per-transaction tinybar cap.' };
  }
  if (!Number.isSafeInteger(ledger.dailySpentCents) || ledger.dailySpentCents < 0) {
    return { allowed: false, code: 'invalid_ledger_state', reason: 'Daily spent counter is invalid.' };
  }
  if (ledger.dailySpentCents + request.amountCents > policy.dailyBudgetCapCents) {
    return { allowed: false, code: 'daily_budget_exceeded', reason: 'Transfer exceeds the daily operating spend cap.' };
  }
  if (request.memo && Buffer.byteLength(request.memo, 'utf8') > 100) {
    return { allowed: false, code: 'memo_too_long', reason: 'Hedera transaction memo must be 100 bytes or fewer.' };
  }

  // Zero use of customer liabilities: only earned revenue or explicit working capital can fund operating spend.
  if (request.fundingSource === 'earned') {
    const earnedCeiling = policy.maxAllocationRatioBps !== undefined
      ? Math.floor((ledger.earnedRevenueCents * policy.maxAllocationRatioBps) / 10_000)
      : ledger.earnedRevenueCents;
    const availableEarned = earnedCeiling - ledger.earnedSpentCents;
    if (request.amountCents > availableEarned) {
      return {
        allowed: false,
        code: 'insufficient_earned_funds',
        reason: 'Available earned revenue allocation is insufficient; customer liabilities cannot be used for operating spend.',
      };
    }
    return { allowed: true, amountAtomic: atomic };
  }

  if (request.fundingSource === 'working-capital') {
    const availableCapital = ledger.workingCapitalFundedCents - ledger.workingCapitalSpentCents;
    if (request.amountCents > availableCapital) {
      return {
        allowed: false,
        code: 'insufficient_working_capital',
        reason: 'Available operator working capital is insufficient; customer liabilities cannot be used for operating spend.',
      };
    }
    return { allowed: true, amountAtomic: atomic };
  }

  return {
    allowed: false,
    code: 'invalid_funding_source',
    reason: 'Funding source must be earned revenue or explicit working capital; customer liabilities are prohibited.',
  };
}

export interface HederaNativeTransferExecution {
  transactionId: string;
  consensusTimestamp: string;
  networkFeeTinybars: string;
  status: string;
}

export interface HederaNativeExecutor {
  transfer(input: {
    network: HederaNetwork;
    observerAccountId: string;
    recipient: string;
    asset: string;
    amountAtomic: bigint;
    memo?: string;
  }): Promise<HederaNativeTransferExecution>;
}

export interface ConstrainedTransferReceipt {
  paymentId: string;
  network: HederaNetwork;
  observerAccountId: string;
  recipient: string;
  asset: string;
  amountAtomic: string;
  amountCents: number;
  fundingSource: 'earned' | 'working-capital';
  transactionId: string;
  consensusTimestamp: string;
  networkFeeTinybars: string;
  hashScanUrl: string;
}

export type ConstrainedTransferOutcome =
  | { ok: true; broadcast: true; receipt: ConstrainedTransferReceipt }
  | { ok: false; broadcast: boolean; code: string; reason: string };

export interface ConstrainedHederaSigner {
  readonly network: HederaNetwork;
  readonly observerAccountId: string;
  readonly treasuryAccountId: string | undefined;
  policySummary(): Omit<NativeTransferPolicy, 'perTxCapTinybars' | 'maxAtomicPerCentByAsset'> & {
    perTxCapTinybars?: string;
    maxAtomicPerCentByAsset: Record<string, string>;
  };
  executeTransfer(request: NativeTransferRequest, ledger: LedgerBalancesForGuard): Promise<ConstrainedTransferOutcome>;
  toJSON(): Record<string, unknown>;
}

/**
 * Isolated Hedera native signer that evaluates all transfer guard invariants
 * before invoking the underlying executor and never exposes private keys.
 */
export function createConstrainedHederaSigner(options: {
  policy: NativeTransferPolicy;
  executor: HederaNativeExecutor;
  credentialSentinel?: string;
}): ConstrainedHederaSigner {
  const policySnapshot: NativeTransferPolicy = {
    ...options.policy,
    allowedRecipients: [...options.policy.allowedRecipients],
    allowedAssets: [...options.policy.allowedAssets],
    maxAtomicPerCentByAsset: { ...options.policy.maxAtomicPerCentByAsset },
  };
  const sentinel = options.credentialSentinel;

  function summary() {
    return {
      network: policySnapshot.network,
      observerAccountId: policySnapshot.observerAccountId,
      ...(policySnapshot.treasuryAccountId ? { treasuryAccountId: policySnapshot.treasuryAccountId } : {}),
      allowedRecipients: [...policySnapshot.allowedRecipients],
      allowedAssets: [...policySnapshot.allowedAssets],
      perTxCapCents: policySnapshot.perTxCapCents,
      dailyBudgetCapCents: policySnapshot.dailyBudgetCapCents,
      ...(policySnapshot.perTxCapTinybars !== undefined ? { perTxCapTinybars: policySnapshot.perTxCapTinybars.toString() } : {}),
      ...(policySnapshot.maxAllocationRatioBps !== undefined ? { maxAllocationRatioBps: policySnapshot.maxAllocationRatioBps } : {}),
      maxAtomicPerCentByAsset: Object.fromEntries(Object.entries(policySnapshot.maxAtomicPerCentByAsset).map(([asset, bound]) => [asset, bound.toString()])),
    };
  }

  return {
    network: policySnapshot.network,
    observerAccountId: policySnapshot.observerAccountId,
    treasuryAccountId: policySnapshot.treasuryAccountId,
    policySummary: summary,
    toJSON() {
      return {
        network: policySnapshot.network,
        observerAccountId: policySnapshot.observerAccountId,
        treasuryAccountId: policySnapshot.treasuryAccountId ?? null,
        policy: summary(),
      };
    },
    async executeTransfer(request, ledger) {
      const decision = evaluateNativeTransferGuard(request, policySnapshot, ledger);
      if (!decision.allowed) {
        return { ok: false, broadcast: false, code: decision.code, reason: decision.reason };
      }

      let execution: HederaNativeTransferExecution;
      try {
        execution = await options.executor.transfer({
          network: policySnapshot.network,
          observerAccountId: policySnapshot.observerAccountId,
          recipient: request.recipient,
          asset: request.asset,
          amountAtomic: decision.amountAtomic,
          ...(request.memo ? { memo: request.memo } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? redactSecret(error.message, sentinel) : 'Hedera native transfer failed.';
        return { ok: false, broadcast: true, code: 'hedera_transfer_failed', reason: message };
      }

      if (execution.status !== 'SUCCESS' || !execution.transactionId) {
        return {
          ok: false,
          broadcast: true,
          code: 'hedera_transfer_unsuccessful',
          reason: `Hedera transfer returned status ${execution.status || 'UNKNOWN'}.`,
        };
      }

      return {
        ok: true,
        broadcast: true,
        receipt: {
          paymentId: request.paymentId,
          network: policySnapshot.network,
          observerAccountId: policySnapshot.observerAccountId,
          recipient: request.recipient,
          asset: request.asset,
          amountAtomic: decision.amountAtomic.toString(),
          amountCents: request.amountCents,
          fundingSource: request.fundingSource as 'earned' | 'working-capital',
          transactionId: execution.transactionId,
          consensusTimestamp: execution.consensusTimestamp,
          networkFeeTinybars: execution.networkFeeTinybars,
          hashScanUrl: hashScanTransactionUrl(policySnapshot.network, execution.transactionId),
        },
      };
    },
  };
}

export interface HcsTopicSubmitAdapter {
  submit(topicId: string, message: string): Promise<{
    topicId: string;
    sequenceNumber: number;
    consensusTimestamp: string;
    message: string;
    transactionId: string;
  }>;
  verifyReceipt(
    receipt: { topicId: string; sequenceNumber: number; consensusTimestamp: string; message: string; transactionId: string },
    expected: { topicId: string; message: string },
  ): Promise<boolean>;
}

export type FinancialCommitmentType = 'CUSTOMER_DEPOSIT' | 'USAGE_REVENUE' | 'RESOURCE_PURCHASE' | 'P_AND_L_SNAPSHOT';

export interface FinancialCommitmentInput {
  tenantId: string;
  commitmentType: FinancialCommitmentType;
  referenceId: string;
  network: HederaNetwork;
  asset: string;
  amountCents: number;
  feeCents: number;
  fundingSource: 'customer-deposit' | 'earned' | 'working-capital';
  transactionId?: string;
  deliveryId?: string;
  recordedAt?: string;
}

export interface PublishedFinancialCommitment {
  topicId: string;
  sequenceNumber: number;
  consensusTimestamp: string;
  transactionId: string;
  commitmentDigest: string;
  hashScanUrl: string;
  message: string;
}

export interface HcsFinancialCommitmentPublisher {
  readonly network: HederaNetwork;
  readonly topicId: string;
  publish(input: FinancialCommitmentInput): Promise<PublishedFinancialCommitment>;
}

/**
 * Publishes redacted financial commitments to HCS (never publishing raw tenant IDs,
 * raw invoices, private code, prompts, or secret keys) and verifies Mirror Node consensus.
 */
export function createHcsFinancialCommitmentPublisher(options: {
  network: HederaNetwork;
  topicId: string;
  adapter: HcsTopicSubmitAdapter;
}): HcsFinancialCommitmentPublisher {
  if (!TOPIC_PATTERN.test(options.topicId)) {
    throw new Error('Invalid HCS topic ID for financial commitments.');
  }

  return {
    network: options.network,
    topicId: options.topicId,
    async publish(input) {
      if (input.network !== options.network) {
        throw new Error('Financial commitment network does not match HCS publisher network.');
      }
      if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 0 || !Number.isSafeInteger(input.feeCents) || input.feeCents < 0) {
        throw new Error('Financial commitment amounts must be non-negative safe integers.');
      }
      const payload = {
        schema: 'agentseal.hedera.finance.v1',
        commitmentType: input.commitmentType,
        tenantDigest: sha256Hex(`agentseal:tenant:v1\0${input.tenantId}`),
        referenceDigest: sha256Hex(`agentseal:finance-ref:v1\0${input.referenceId}`),
        network: input.network,
        asset: input.asset,
        amountCents: input.amountCents,
        feeCents: input.feeCents,
        fundingSource: input.fundingSource,
        ...(input.transactionId ? { transactionId: input.transactionId } : {}),
        ...(input.deliveryId ? { deliveryDigest: sha256Hex(`agentseal:delivery:v1\0${input.deliveryId}`) } : {}),
        recordedAt: input.recordedAt ?? new Date().toISOString(),
      };
      const message = JSON.stringify(payload);
      if (Buffer.byteLength(message, 'utf8') > 1024) {
        throw new Error('Redacted HCS financial commitment exceeds 1024 bytes.');
      }
      if (/-----BEGIN[^-]+PRIVATE KEY-----/.test(message)) {
        throw new Error('Refused to publish private key material to HCS.');
      }
      const receipt = await options.adapter.submit(options.topicId, message);
      const verified = receipt.topicId === options.topicId
        && receipt.message === message
        && (await options.adapter.verifyReceipt(receipt, { topicId: options.topicId, message }));
      if (!verified) {
        throw new Error('HCS financial commitment receipt failed Mirror Node verification.');
      }
      return {
        topicId: receipt.topicId,
        sequenceNumber: receipt.sequenceNumber,
        consensusTimestamp: receipt.consensusTimestamp,
        transactionId: receipt.transactionId,
        commitmentDigest: sha256Hex(message),
        hashScanUrl: hashScanTransactionUrl(options.network, receipt.transactionId),
        message,
      };
    },
  };
}

export interface ResourceDeliveryReceipt {
  delivered: boolean;
  deliveryId?: string;
  resourceSummary?: string;
  deliveredAt?: string;
  reason?: string;
}

export interface ResourceProviderDeliveryVerifier {
  verifyDelivery(input: {
    paymentId: string;
    transactionId: string;
    network: HederaNetwork;
    recipient: string;
    asset: string;
    amountAtomic: string;
    purpose: string;
  }): Promise<ResourceDeliveryReceipt>;
}

/** Creates a fail-closed provider receipt client. The endpoint must bind its response to the full payment request. */
export function createResourceProviderDeliveryVerifierFromEnvironment(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): ResourceProviderDeliveryVerifier | undefined {
  const endpoint = env.AGENTSEAL_HEDERA_DELIVERY_VERIFY_URL?.trim();
  const token = env.AGENTSEAL_HEDERA_DELIVERY_VERIFY_TOKEN?.trim();
  if (!endpoint && !token) return undefined;
  if (!endpoint || !token) throw new Error('Hedera provider delivery verification requires both endpoint and bearer token.');
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new Error('Hedera provider delivery verification endpoint must be a valid HTTPS URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Hedera provider delivery verification endpoint must use HTTPS and contain no credentials, query, or fragment.');
  }

  return {
    async verifyDelivery(input) {
      try {
        const response = await fetcher(url, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return { delivered: false, reason: 'Provider delivery receipt could not be verified.' };
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) return { delivered: false, reason: 'Provider delivery receipt was invalid.' };
        const receipt = body as Record<string, unknown>;
        const allowedKeys = new Set(['paymentId', 'transactionId', 'network', 'recipient', 'asset', 'amountAtomic', 'purpose', 'delivered', 'deliveryId', 'resourceSummary', 'deliveredAt']);
        if (Object.keys(receipt).some((key) => !allowedKeys.has(key))) return { delivered: false, reason: 'Provider delivery receipt contained unsupported fields.' };
        const exactMatch = receipt.paymentId === input.paymentId
          && receipt.transactionId === input.transactionId
          && receipt.network === input.network
          && receipt.recipient === input.recipient
          && receipt.asset === input.asset
          && receipt.amountAtomic === input.amountAtomic
          && receipt.purpose === input.purpose;
        const deliveredAt = typeof receipt.deliveredAt === 'string' ? Date.parse(receipt.deliveredAt) : Number.NaN;
        const deliveryId = typeof receipt.deliveryId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(receipt.deliveryId) ? receipt.deliveryId : undefined;
        const resourceSummary = typeof receipt.resourceSummary === 'string' && receipt.resourceSummary.length <= 240 && !/[\u0000-\u001f\u007f]/.test(receipt.resourceSummary)
          ? receipt.resourceSummary
          : undefined;
        const timeValid = Number.isFinite(deliveredAt) && deliveredAt <= Date.now() + 5 * 60_000;
        if (receipt.delivered !== true || !exactMatch || !deliveryId || !resourceSummary || !timeValid) {
          return { delivered: false, ...(deliveryId ? { deliveryId } : {}), reason: 'Provider delivery receipt did not match the payment or was incomplete.' };
        }
        return { delivered: true, deliveryId, resourceSummary, deliveredAt: new Date(deliveredAt).toISOString() };
      } catch {
        return { delivered: false, reason: 'Provider delivery receipt could not be verified.' };
      }
    },
  };
}

export type ResourcePurchaseResult =
  | {
      ok: true;
      receipt: ConstrainedTransferReceipt;
      delivery: { status: 'DELIVERED' | 'FAILED' | 'UNVERIFIED'; delivered: boolean; deliveryId?: string; resourceSummary?: string; deliveredAt?: string; reason?: string };
      commitment?: PublishedFinancialCommitment;
    }
  | {
      ok: false;
      broadcast: boolean;
      code: string;
      reason: string;
    };

/**
 * Executes a policy-guarded native Hedera purchase, verifies provider resource delivery,
 * and optionally publishes a redacted financial commitment to HCS.
 */
export async function executeResourcePurchase(input: {
  tenantId: string;
  request: NativeTransferRequest;
  ledger: LedgerBalancesForGuard;
  signer: ConstrainedHederaSigner;
  deliveryVerifier?: ResourceProviderDeliveryVerifier;
  hcsPublisher?: HcsFinancialCommitmentPublisher;
  feeCents?: number;
}): Promise<ResourcePurchaseResult> {
  if (!input.deliveryVerifier) {
    return { ok: false, broadcast: false, code: 'delivery_verifier_required', reason: 'Verified provider delivery is required before a native transfer can be sent.' };
  }
  const transfer = await input.signer.executeTransfer(input.request, input.ledger);
  if (!transfer.ok) {
    return transfer;
  }

  let delivery: { status: 'DELIVERED' | 'FAILED' | 'UNVERIFIED'; delivered: boolean; deliveryId?: string; resourceSummary?: string; deliveredAt?: string; reason?: string } = {
    status: 'UNVERIFIED', delivered: false, reason: 'Provider delivery could not be verified.',
  };

  if (input.deliveryVerifier) {
    try {
      const verifiedDelivery = await input.deliveryVerifier.verifyDelivery({
        paymentId: transfer.receipt.paymentId,
        transactionId: transfer.receipt.transactionId,
        network: transfer.receipt.network,
        recipient: transfer.receipt.recipient,
        asset: transfer.receipt.asset,
        amountAtomic: transfer.receipt.amountAtomic,
        purpose: input.request.purpose,
      });
      delivery = {
        status: verifiedDelivery.delivered ? 'DELIVERED' : 'FAILED',
        delivered: verifiedDelivery.delivered,
        ...(verifiedDelivery.deliveryId ? { deliveryId: verifiedDelivery.deliveryId } : {}),
        ...(verifiedDelivery.resourceSummary ? { resourceSummary: verifiedDelivery.resourceSummary } : {}),
        ...(verifiedDelivery.deliveredAt ? { deliveredAt: verifiedDelivery.deliveredAt } : {}),
        ...(verifiedDelivery.reason ? { reason: verifiedDelivery.reason } : {}),
      };
    } catch (error) {
      delivery = {
        status: 'FAILED',
        delivered: false,
        reason: error instanceof Error ? error.message : 'Delivery verification failed.',
      };
    }
  }

  let commitment: PublishedFinancialCommitment | undefined;
  if (input.hcsPublisher) {
    commitment = await input.hcsPublisher.publish({
      tenantId: input.tenantId,
      commitmentType: 'RESOURCE_PURCHASE',
      referenceId: transfer.receipt.paymentId,
      network: transfer.receipt.network,
      asset: transfer.receipt.asset,
      amountCents: transfer.receipt.amountCents,
      feeCents: input.feeCents ?? 0,
      fundingSource: transfer.receipt.fundingSource,
      transactionId: transfer.receipt.transactionId,
      ...(delivery.deliveryId ? { deliveryId: delivery.deliveryId } : {}),
    });
  }

  return {
    ok: true,
    receipt: transfer.receipt,
    delivery,
    ...(commitment ? { commitment } : {}),
  };
}

export interface ReconcileExpenseRow {
  id: string;
  amountCents: number;
  feeCents: number;
  fundingSource: 'earned' | 'working-capital';
  status: 'CONFIRMED' | 'PENDING_DELIVERY' | 'FAILED';
  deliveryStatus: 'DELIVERED' | 'PENDING' | 'FAILED' | 'UNVERIFIED';
}

export interface EconomicsReconciliation {
  depositedCents: number;
  earnedRevenueCents: number;
  refundedCents: number;
  customerLiabilityCents: number;
  activeReservedCents: number;
  availableCustomerCreditsCents: number;
  protectedCustomerReserveCents: number;
  workingCapitalFundedCents: number;
  workingCapitalExpensesCents: number;
  remainingWorkingCapitalCents: number;
  earnedFundedExpensesCents: number;
  remainingEarnedAllocationCents: number;
  directProviderExpensesCents: number;
  totalFeesCents: number;
  contributionCents: number;
  invariants: {
    noLiabilityCommingling: boolean;
    nonNegativeBalances: boolean;
    reconciled: boolean;
  };
}

/**
 * Reconciles integer-cent customer deposits, liabilities, earned usage revenue,
 * working capital, provider expenses, and fees without floating-point math.
 */
export function reconcileOperatingEconomics(input: {
  depositedCents: number;
  earnedRevenueCents: number;
  refundedCents?: number;
  activeReservedCents: number;
  workingCapitalFundedCents: number;
  providerExpenses: ReconcileExpenseRow[];
  additionalFeesCents?: number;
}): EconomicsReconciliation {
  const refundedCents = input.refundedCents ?? 0;
  const additionalFeesCents = input.additionalFeesCents ?? 0;
  for (const val of [
    input.depositedCents,
    input.earnedRevenueCents,
    refundedCents,
    input.activeReservedCents,
    input.workingCapitalFundedCents,
    additionalFeesCents,
  ]) {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new RangeError('Reconciliation inputs must be non-negative safe integers.');
    }
  }

  const customerLiabilityCents = input.depositedCents - input.earnedRevenueCents - refundedCents;
  const availableCustomerCreditsCents = customerLiabilityCents - input.activeReservedCents;

  let earnedFundedExpensesCents = 0;
  let workingCapitalExpensesCents = 0;
  let expenseFeesCents = 0;

  for (const row of input.providerExpenses) {
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents < 0 || !Number.isSafeInteger(row.feeCents) || row.feeCents < 0) {
      throw new RangeError('Expense amounts and fees must be non-negative safe integers.');
    }
    if (row.status === 'FAILED') continue;
    expenseFeesCents += row.feeCents;
    if (row.fundingSource === 'earned') earnedFundedExpensesCents += row.amountCents;
    else workingCapitalExpensesCents += row.amountCents;
  }

  const directProviderExpensesCents = earnedFundedExpensesCents + workingCapitalExpensesCents;
  const totalFeesCents = expenseFeesCents + additionalFeesCents;
  const contributionCents = input.earnedRevenueCents - directProviderExpensesCents - totalFeesCents;
  const remainingEarnedAllocationCents = input.earnedRevenueCents - earnedFundedExpensesCents;
  const remainingWorkingCapitalCents = input.workingCapitalFundedCents - workingCapitalExpensesCents;

  const nonNegativeBalances = customerLiabilityCents >= 0
    && availableCustomerCreditsCents >= 0
    && remainingEarnedAllocationCents >= 0
    && remainingWorkingCapitalCents >= 0;
  const noLiabilityCommingling = earnedFundedExpensesCents <= input.earnedRevenueCents
    && workingCapitalExpensesCents <= input.workingCapitalFundedCents;
  const reconciled = nonNegativeBalances
    && noLiabilityCommingling
    && customerLiabilityCents === input.depositedCents - input.earnedRevenueCents - refundedCents;

  return {
    depositedCents: input.depositedCents,
    earnedRevenueCents: input.earnedRevenueCents,
    refundedCents,
    customerLiabilityCents,
    activeReservedCents: input.activeReservedCents,
    availableCustomerCreditsCents,
    protectedCustomerReserveCents: customerLiabilityCents,
    workingCapitalFundedCents: input.workingCapitalFundedCents,
    workingCapitalExpensesCents,
    remainingWorkingCapitalCents,
    earnedFundedExpensesCents,
    remainingEarnedAllocationCents,
    directProviderExpensesCents,
    totalFeesCents,
    contributionCents,
    invariants: {
      noLiabilityCommingling,
      nonNegativeBalances,
      reconciled,
    },
  };
}

/**
 * Builds a live Hiero SDK native transfer executor and HCS publisher from environment
 * variables, failing closed if partial or invalid configuration is detected.
 */
export function createHieroEconomicsRuntimeFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): {
  signer: ConstrainedHederaSigner;
  hcsPublisher?: HcsFinancialCommitmentPublisher;
  close(): void;
} | undefined {
  const keys = [
    'HEDERA_OBSERVER_ACCOUNT_ID',
    'HEDERA_OBSERVER_PRIVATE_KEY',
    'HEDERA_ALLOWED_RECIPIENTS',
    'HEDERA_PER_TX_CAP_CENTS',
    'HEDERA_DAILY_BUDGET_CAP_CENTS',
    'HEDERA_MAX_ATOMIC_PER_CENT_BY_ASSET',
  ];
  const anySet = keys.some((key) => Boolean(env[key]));
  if (!anySet) return undefined;

  const network = env.HEDERA_NETWORK;
  const observerAccountId = env.HEDERA_OBSERVER_ACCOUNT_ID;
  const observerPrivateKey = env.HEDERA_OBSERVER_PRIVATE_KEY;
  const treasuryAccountId = env.HEDERA_TREASURY_ACCOUNT_ID;
  const recipientsRaw = env.HEDERA_ALLOWED_RECIPIENTS;
  const perTxCapCents = Number(env.HEDERA_PER_TX_CAP_CENTS ?? 0);
  const dailyBudgetCapCents = Number(env.HEDERA_DAILY_BUDGET_CAP_CENTS ?? 0);
  let maxAtomicPerCentByAsset: Record<string, bigint>;
  try {
    const raw = JSON.parse(env.HEDERA_MAX_ATOMIC_PER_CENT_BY_ASSET ?? '') as Record<string, string>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
    maxAtomicPerCentByAsset = Object.fromEntries(Object.entries(raw).map(([asset, value]) => {
      if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new Error();
      return [asset, BigInt(value)];
    }));
  } catch {
    throw new Error('HEDERA_MAX_ATOMIC_PER_CENT_BY_ASSET must be JSON mapping each allowed asset to a positive conservative atomic-units-per-cent bound.');
  }

  if (network !== 'testnet' && network !== 'mainnet') {
    throw new Error('HEDERA_NETWORK must be explicitly testnet or mainnet.');
  }
  if (!observerAccountId || !observerPrivateKey || !recipientsRaw) {
    throw new Error('Observer account ID, observer private key, and allowed recipients are required.');
  }
  if (!isValidAccountId(observerAccountId)) {
    throw new Error('HEDERA_OBSERVER_ACCOUNT_ID is invalid.');
  }
  if (treasuryAccountId && !isValidAccountId(treasuryAccountId)) {
    throw new Error('HEDERA_TREASURY_ACCOUNT_ID is invalid.');
  }
  const allowedRecipients = recipientsRaw.split(',').map((item) => item.trim()).filter(Boolean);
  if (!allowedRecipients.length || allowedRecipients.some((item) => !isValidAccountId(item))) {
    throw new Error('HEDERA_ALLOWED_RECIPIENTS must list valid Hedera account IDs.');
  }
  const allowedAssets = (env.HEDERA_ALLOWED_ASSETS ?? 'HBAR').split(',').map((item) => item.trim()).filter(Boolean);
  if (!allowedAssets.length) {
    throw new Error('HEDERA_ALLOWED_ASSETS must list at least one approved asset.');
  }
  if (allowedAssets.some((asset) => maxAtomicPerCentByAsset[asset] === undefined)
      || Object.keys(maxAtomicPerCentByAsset).some((asset) => !allowedAssets.includes(asset))) {
    throw new Error('Every approved Hedera asset must have exactly one atomic-units-per-cent safety bound.');
  }
  if (!Number.isSafeInteger(perTxCapCents) || perTxCapCents <= 0 || !Number.isSafeInteger(dailyBudgetCapCents) || dailyBudgetCapCents <= 0) {
    throw new Error('HEDERA_PER_TX_CAP_CENTS and HEDERA_DAILY_BUDGET_CAP_CENTS must be positive integers.');
  }

  const client = network === 'testnet' ? Client.forTestnet() : Client.forMainnet();
  client.setOperator(AccountId.fromString(observerAccountId), PrivateKey.fromString(observerPrivateKey));

  const executor: HederaNativeExecutor = {
    async transfer(req) {
      const tx = new TransferTransaction();
      if (req.memo) tx.setTransactionMemo(req.memo);
      if (req.asset === 'HBAR') {
        const hbar = Hbar.fromTinybars(req.amountAtomic.toString());
        tx.addHbarTransfer(AccountId.fromString(req.observerAccountId), hbar.negated());
        tx.addHbarTransfer(AccountId.fromString(req.recipient), hbar);
      } else {
        const token = TokenId.fromString(req.asset);
        const amount = Number(req.amountAtomic);
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          throw new Error('HTS token transfer amount exceeds safe integer range.');
        }
        tx.addTokenTransfer(token, AccountId.fromString(req.observerAccountId), -amount);
        tx.addTokenTransfer(token, AccountId.fromString(req.recipient), amount);
      }
      const response = await tx.execute(client);
      const [receipt, record] = await Promise.all([response.getReceipt(client), response.getRecord(client)]);
      const feeTinybars = record.transactionFee
        ? BigInt(Math.round(Number(record.transactionFee.toTinybars().toString()))).toString()
        : (TINYBARS_PER_HBAR * 0n).toString();
      return {
        transactionId: response.transactionId.toString(),
        consensusTimestamp: record.consensusTimestamp.toString(),
        networkFeeTinybars: feeTinybars,
        status: receipt.status.toString(),
      };
    },
  };

  const signer = createConstrainedHederaSigner({
    policy: {
      network,
      observerAccountId,
      ...(treasuryAccountId ? { treasuryAccountId } : {}),
      allowedRecipients,
      allowedAssets,
      perTxCapCents,
      dailyBudgetCapCents,
      maxAtomicPerCentByAsset,
    },
    executor,
    credentialSentinel: observerPrivateKey,
  });

  const topicId = env.HEDERA_FINANCE_TOPIC_ID ?? env.HEDERA_EVIDENCE_TOPIC_ID;
  const mirrorNodeBaseUrl = env.HEDERA_MIRROR_NODE_URL ?? MIRROR_NODES[network];
  let hcsPublisher: HcsFinancialCommitmentPublisher | undefined;
  if (topicId) {
    if (!TOPIC_PATTERN.test(topicId)) {
      client.close();
      throw new Error('HEDERA_FINANCE_TOPIC_ID is invalid.');
    }
    const base = new URL(mirrorNodeBaseUrl);
    if (base.protocol !== 'https:') {
      client.close();
      throw new Error('HEDERA_MIRROR_NODE_URL must use HTTPS.');
    }
    hcsPublisher = createHcsFinancialCommitmentPublisher({
      network,
      topicId,
      adapter: {
        async submit(targetTopicId, message) {
          const response = await new TopicMessageSubmitTransaction()
            .setTopicId(targetTopicId)
            .setMessage(Buffer.from(message, 'utf8'))
            .execute(client);
          const [receipt, record] = await Promise.all([response.getReceipt(client), response.getRecord(client)]);
          if (receipt.status.toString() !== 'SUCCESS' || !receipt.topicSequenceNumber) {
            throw new Error(`HCS submission failed (${receipt.status.toString()}).`);
          }
          return {
            topicId: targetTopicId,
            sequenceNumber: Number(receipt.topicSequenceNumber.toString()),
            consensusTimestamp: record.consensusTimestamp.toString(),
            message,
            transactionId: response.transactionId.toString(),
          };
        },
        async verifyReceipt(receipt, expected) {
          const url = new URL(`/api/v1/topics/${encodeURIComponent(expected.topicId)}/messages/${receipt.sequenceNumber}`, base);
          for (let attempt = 0; attempt < 8; attempt += 1) {
            try {
              const res = await fetcher(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
              if (res.ok) {
                const body = (await res.json()) as { topic_id?: string; sequence_number?: number; consensus_timestamp?: string; message?: string };
                const decoded = Buffer.from(body.message ?? '', 'base64').toString('utf8');
                return body.topic_id === expected.topicId
                  && body.sequence_number === receipt.sequenceNumber
                  && body.consensus_timestamp === receipt.consensusTimestamp
                  && decoded === expected.message;
              }
            } catch { /* Retry transient Mirror Node delay. */ }
            if (attempt + 1 < 8) await new Promise((resolve) => setTimeout(resolve, 1500));
          }
          return false;
        },
      },
    });
  }

  return {
    signer,
    ...(hcsPublisher ? { hcsPublisher } : {}),
    close: () => client.close(),
  };
}
