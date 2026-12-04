export type HederaNetwork = 'testnet' | 'mainnet';
const MIRROR_NODES: Record<HederaNetwork, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};
type TokenTransfer = { token_id?: string; account?: string; amount?: number };
type MirrorTransaction = { transaction_id?: string; consensus_timestamp?: string; result?: string; token_transfers?: TokenTransfer[] };
type MirrorResponse = { transactions?: MirrorTransaction[] };
function validAccount(value: string): boolean { return /^(?:\d+\.){2}\d+$/.test(value); }
function mirrorId(transactionId: string): string | undefined {
  const match = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/.exec(transactionId);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}
function canonicalTxId(value: string): string | undefined {
  const match = /^(\d+\.\d+\.\d+)[-@](\d+)[.-](\d{1,9})(?:-\d+)?$/.exec(value);
  return match ? `${match[1]}@${match[2]}.${match[3]}` : undefined;
}
function verifiedDate(timestamp: string): string | null {
  const match = /^(\d+)\.(\d{1,9})$/.exec(timestamp);
  if (!match) return null;
  const millis = Number(match[1]) * 1000 + Number((match[2] + '000').slice(0, 3));
  const date = new Date(millis);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
export interface HederaDepositVerifierOptions {
  network: HederaNetwork;
  mirrorNodeBaseUrl: string;
  tokenId: string;
  tokenDecimals: number;
  recipientsByTenant: Record<string, string>;
  fetcher?: typeof fetch;
}
export function createHederaDepositVerifier(options: HederaDepositVerifierOptions): {
  verify(input: { tenantId: string; network: string; transactionId: string }): Promise<{ network: string; asset: string; transactionId: string; recipient: string; amountCents: number; verifiedAt: string } | null>;
} {
  const expectedUrl = MIRROR_NODES[options.network];
  if (options.mirrorNodeBaseUrl.replace(/\/$/, '') !== expectedUrl || !validAccount(options.tokenId) || !Number.isInteger(options.tokenDecimals) || options.tokenDecimals < 2 || options.tokenDecimals > 18) {
    throw new Error('Hedera verifier network, Mirror Node, token, or decimals configuration is invalid.');
  }
  for (const recipient of Object.values(options.recipientsByTenant)) if (!validAccount(recipient)) throw new Error('Hedera deposit recipient configuration is invalid.');
  const fetcher = options.fetcher ?? fetch;
  return {
    async verify(input) {
      if (input.network !== options.network) return null;
      const recipient = options.recipientsByTenant[input.tenantId];
      const id = mirrorId(input.transactionId);
      if (!recipient || !id) return null;
      let response: Response;
      try {
        response = await fetcher(`${expectedUrl}/api/v1/transactions/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
      } catch { return null; }
      if (!response.ok) return null;
      let body: MirrorResponse;
      try { body = await response.json() as MirrorResponse; } catch { return null; }
      const matching = (body.transactions ?? []).filter((transaction) => canonicalTxId(transaction.transaction_id ?? '') === input.transactionId);
      if (matching.length !== 1) return null;
      const transaction = matching[0]!;
      if (transaction.result !== 'SUCCESS') return null;
      const date = verifiedDate(transaction.consensus_timestamp ?? '');
      if (!date) return null;
      const transfers = (transaction.token_transfers ?? []).filter((item) => item.token_id === options.tokenId && typeof item.account === 'string' && Number.isSafeInteger(item.amount));
      const incoming = transfers.filter((item) => item.account === recipient && Number(item.amount) > 0);
      const outgoing = transfers.filter((item) => item.account !== recipient && Number(item.amount) < 0);
      if (incoming.length !== 1 || outgoing.length < 1) return null;
      const units = incoming[0]!.amount!;
      const unitsPerCent = 10 ** (options.tokenDecimals - 2);
      if (units <= 0 || units % unitsPerCent !== 0) return null;
      const amountCents = units / unitsPerCent;
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 100_000_000) return null;
      return { network: options.network, asset: options.tokenId, transactionId: input.transactionId, recipient, amountCents, verifiedAt: date };
    },
  };
}
