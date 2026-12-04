import { createHash, timingSafeEqual } from 'node:crypto';

const DOMAIN = 'agentseal:financial-expense:v1\0';
const MAX_HEDERA_TINYBAR_UNITS = 9_223_372_036_854_775_807n;
const EXPENSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACCOUNT_ID = /^0\.0\.[1-9][0-9]{0,19}$/;
const TRANSACTION_ID = /^0\.0\.[1-9][0-9]{0,19}@[0-9]{1,12}\.[0-9]{1,9}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export interface FinancialExpenseRecord {
  expenseId: string;
  network: 'hedera-testnet' | 'hedera-mainnet';
  asset: 'HBAR' | string;
  transactionId: string;
  amountAtomic: string;
  feeTinybars: string;
  source: 'earned' | 'prefunded-capital';
  providerDeliveryReceiptDigest: string;
}

export interface FinancialHcsCommitment {
  expenseId: string;
  digest: string;
  message: string;
}

function validateExpense(record: FinancialExpenseRecord): void {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Financial expense record is invalid.');
  const keys = Object.keys(record).sort();
  const expectedKeys = ['amountAtomic', 'asset', 'expenseId', 'feeTinybars', 'network', 'providerDeliveryReceiptDigest', 'source', 'transactionId'].sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) throw new Error('Financial expense record fields are invalid.');
  if (typeof record.expenseId !== 'string' || !EXPENSE_ID.test(record.expenseId)) throw new Error('Financial expense ID must be an opaque UUID.');
  if (record.network !== 'hedera-testnet' && record.network !== 'hedera-mainnet') throw new Error('Financial expense network is invalid.');
  if (typeof record.asset !== 'string' || (record.asset !== 'HBAR' && !ACCOUNT_ID.test(record.asset))) throw new Error('Financial expense asset is invalid.');
  if (typeof record.transactionId !== 'string' || !TRANSACTION_ID.test(record.transactionId)) throw new Error('Financial expense transaction ID is invalid.');
  if (typeof record.amountAtomic !== 'string' || !/^[1-9][0-9]{0,18}$/.test(record.amountAtomic) || BigInt(record.amountAtomic) > MAX_HEDERA_TINYBAR_UNITS) throw new Error('Financial expense amount is invalid.');
  if (typeof record.feeTinybars !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(record.feeTinybars) || BigInt(record.feeTinybars) > MAX_HEDERA_TINYBAR_UNITS) throw new Error('Financial expense fee is invalid.');
  if (record.source !== 'earned' && record.source !== 'prefunded-capital') throw new Error('Financial expense source classification is invalid.');
  if (typeof record.providerDeliveryReceiptDigest !== 'string' || !SHA256.test(record.providerDeliveryReceiptDigest)) throw new Error('Financial expense provider receipt digest is invalid.');
}

function canonicalExpense(record: FinancialExpenseRecord): string {
  return JSON.stringify({
    expenseId: record.expenseId.toLowerCase(),
    network: record.network,
    asset: record.asset,
    transactionId: record.transactionId,
    amountAtomic: record.amountAtomic,
    feeTinybars: record.feeTinybars,
    source: record.source,
    providerDeliveryReceiptDigest: record.providerDeliveryReceiptDigest,
  });
}

function expenseDigest(record: FinancialExpenseRecord): string {
  return createHash('sha256').update(DOMAIN, 'utf8').update(canonicalExpense(record), 'utf8').digest('hex');
}

export function createFinancialHcsCommitment(record: FinancialExpenseRecord): FinancialHcsCommitment {
  validateExpense(record);
  const expenseId = record.expenseId.toLowerCase();
  const digest = expenseDigest(record);
  return { expenseId, digest, message: JSON.stringify({ expenseId, digest }) };
}

export function verifyFinancialHcsCommitment(record: FinancialExpenseRecord, message: string): boolean {
  try {
    validateExpense(record);
    if (typeof message !== 'string' || message.length > 256) return false;
    const parsed: unknown = JSON.parse(message);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const candidate = parsed as Record<string, unknown>;
    const keys = Object.keys(candidate).sort();
    if (keys.length !== 2 || keys[0] !== 'digest' || keys[1] !== 'expenseId') return false;
    if (candidate.expenseId !== record.expenseId.toLowerCase() || typeof candidate.digest !== 'string' || !SHA256.test(candidate.digest)) return false;
    const expected = Buffer.from(expenseDigest(record), 'hex');
    const actual = Buffer.from(candidate.digest, 'hex');
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
