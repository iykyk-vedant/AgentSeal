import {
  authorizeBridgeCredit,
  authorizeOperatingSpend,
  authorizeSwapExecution,
  classifyOperatingFunds,
  matchesPolicyIdentifier,
  summarizeOperatingLedger,
  validateSwapQuote,
  type BridgeStatus,
  type OperatingLedgerEntry,
} from '@agentseal/policy';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  maxUint256,
  type Chain,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrum, base, baseSepolia, mainnet, optimism, polygon, sepolia } from 'viem/chains';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const DEFAULT_TRADING_API_URL = 'https://trade-api.gateway.uniswap.org/v1';

const evmAddressRegex = /^0x[a-fA-F0-9]{40}$/;
const hexBytesRegex = /^0x(?:[a-fA-F0-9]{2})*$/;
const txHashRegex = /^0x[a-fA-F0-9]{64}$/;
const privateKeyRegex = /^0x[a-fA-F0-9]{64}$/;

const KNOWN_CHAINS: Record<number, Chain> = {
  1: mainnet,
  10: optimism,
  137: polygon,
  8453: base,
  42161: arbitrum,
  84532: baseSepolia,
  11155111: sepolia,
};

export class UniswapTreasuryError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UniswapTreasuryError';
  }
}

function isEvmAddress(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && evmAddressRegex.test(value);
}

function isHexBytes(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && hexBytesRegex.test(value);
}

function isTxHash(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && txHashRegex.test(value);
}

function assertHttpsUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UniswapTreasuryError(400, 'invalid_url', `${label} must be an absolute HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
    throw new UniswapTreasuryError(400, 'invalid_url', `${label} must use HTTPS without embedded credentials or a fragment.`);
  }
  return parsed.toString().replace(/\/$/, '');
}

function parsePositiveBigInt(value: string | bigint, code: string, label: string): bigint {
  try {
    const parsed = typeof value === 'bigint' ? value : BigInt(value);
    if (parsed <= 0n) throw new Error('non-positive');
    return parsed;
  } catch {
    throw new UniswapTreasuryError(400, code, `${label} must be a positive integer.`);
  }
}

function parseNonNegativeBigInt(value: string | bigint | undefined, code: string, label: string): bigint {
  if (value === undefined) return 0n;
  try {
    const parsed = typeof value === 'bigint' ? value : BigInt(value);
    if (parsed < 0n) throw new Error('negative');
    return parsed;
  } catch {
    throw new UniswapTreasuryError(400, code, `${label} must be a non-negative integer.`);
  }
}

function resolveViemChain(chainId: number, rpcUrl: string, networkName: string): Chain {
  const known = KNOWN_CHAINS[chainId];
  if (known) return known;
  return defineChain({
    id: chainId,
    name: networkName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export interface EvmTxPayload {
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
  chainId: number;
}

export interface CheckApprovalInput {
  walletAddress: `0x${string}`;
  token: `0x${string}`;
  chainId: number;
  amount: string;
  tokenOut?: `0x${string}` | undefined;
  tokenOutChainId?: number | undefined;
  includeGasInfo?: boolean | undefined;
}

export interface CheckApprovalResponse {
  approval: EvmTxPayload | null;
  cancel: EvmTxPayload | null;
  gasFee?: string | undefined;
}

export interface QuoteRequestInput {
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  tokenInChainId: number;
  tokenOutChainId: number;
  type: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  amount: string;
  swapper: `0x${string}`;
  slippageTolerance: number;
}

export interface UniswapQuoteResponse {
  routing: string;
  quoteId: string;
  issuedAt: number;
  expiresAt: number;
  expectedOutput: bigint;
  minimumOutput: bigint;
  slippageBps: number;
  permitData?: Record<string, unknown> | undefined;
  raw: Record<string, unknown>;
}

export interface SwapRequestInput {
  quote: Record<string, unknown>;
  signature?: string | undefined;
  permitData?: Record<string, unknown> | undefined;
  simulateTransaction?: boolean | undefined;
}

export interface UniswapSwapTxResponse {
  swap: EvmTxPayload;
}

export interface UniswapTradingApiClient {
  checkApproval(input: CheckApprovalInput): Promise<CheckApprovalResponse>;
  getQuote(input: QuoteRequestInput): Promise<UniswapQuoteResponse>;
  createSwap(input: SwapRequestInput): Promise<UniswapSwapTxResponse>;
}

function parseApiTxPayload(raw: unknown, label: string): EvmTxPayload | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') {
    throw new UniswapTreasuryError(502, 'uniswap_invalid_response', `Uniswap ${label} payload is invalid.`);
  }
  const obj = raw as Record<string, unknown>;
  if (!isEvmAddress(obj.to) || !isHexBytes(obj.data)) {
    throw new UniswapTreasuryError(502, 'uniswap_invalid_response', `Uniswap ${label} payload has invalid target or calldata.`);
  }
  const value = parseNonNegativeBigInt(
    obj.value === undefined ? '0' : String(obj.value),
    'uniswap_invalid_response',
    `${label} value`,
  );
  const chainId = Number(obj.chainId ?? 0);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new UniswapTreasuryError(502, 'uniswap_invalid_response', `Uniswap ${label} payload has an invalid chainId.`);
  }
  return { to: obj.to, data: obj.data, value, chainId };
}

export function createUniswapTradingApiClient(options: {
  apiKey: string;
  baseUrl?: string | undefined;
  fetcher?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  defaultQuoteTtlSeconds?: number | undefined;
}): UniswapTradingApiClient {
  if (!options.apiKey || typeof options.apiKey !== 'string' || options.apiKey.trim().length === 0) {
    throw new UniswapTreasuryError(400, 'uniswap_api_key_missing', 'A Uniswap Trading API key is required.');
  }
  const baseUrl = assertHttpsUrl(options.baseUrl ?? DEFAULT_TRADING_API_URL, 'Uniswap Trading API URL');
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const defaultQuoteTtlSeconds = options.defaultQuoteTtlSeconds ?? 120;
  const apiKey = options.apiKey;

  async function postJson(path: '/quote' | '/check_approval' | '/swap', body: Record<string, unknown>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new UniswapTreasuryError(502, 'uniswap_network_error', `Uniswap Trading API request to ${path} failed.`);
    }
    if (!response.ok) {
      throw new UniswapTreasuryError(502, 'uniswap_api_error', `Uniswap Trading API ${path} returned status ${response.status}.`);
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new UniswapTreasuryError(502, 'uniswap_invalid_response', `Uniswap Trading API ${path} returned invalid JSON.`);
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new UniswapTreasuryError(502, 'uniswap_invalid_response', `Uniswap Trading API ${path} returned an empty response.`);
    }
    return parsed as Record<string, unknown>;
  }

  return {
    async checkApproval(input) {
      const payload = await postJson('/check_approval', {
        walletAddress: input.walletAddress,
        token: input.token,
        chainId: input.chainId,
        amount: input.amount,
        ...(input.tokenOut ? { tokenOut: input.tokenOut } : {}),
        ...(input.tokenOutChainId !== undefined ? { tokenOutChainId: input.tokenOutChainId } : {}),
        ...(input.includeGasInfo !== undefined ? { includeGasInfo: input.includeGasInfo } : {}),
      });
      return {
        approval: parseApiTxPayload(payload.approval, 'approval'),
        cancel: parseApiTxPayload(payload.cancel, 'cancel'),
        ...(typeof payload.gasFee === 'string' ? { gasFee: payload.gasFee } : {}),
      };
    },

    async getQuote(input) {
      const payload = await postJson('/quote', {
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        tokenInChainId: input.tokenInChainId,
        tokenOutChainId: input.tokenOutChainId,
        type: input.type,
        amount: input.amount,
        swapper: input.swapper,
        slippageTolerance: input.slippageTolerance,
      });
      const routing = typeof payload.routing === 'string' ? payload.routing : '';
      const rawQuote = payload.quote;
      if (!routing || !rawQuote || typeof rawQuote !== 'object') {
        throw new UniswapTreasuryError(502, 'uniswap_invalid_response', 'Uniswap quote response is missing routing or quote details.');
      }
      const quoteObj = rawQuote as Record<string, unknown>;
      const outputObj = (quoteObj.output && typeof quoteObj.output === 'object' ? quoteObj.output : {}) as Record<string, unknown>;
      const expectedRaw = outputObj.amount ?? quoteObj.amountOut;
      if (typeof expectedRaw !== 'string' && typeof expectedRaw !== 'number' && typeof expectedRaw !== 'bigint') {
        throw new UniswapTreasuryError(502, 'uniswap_invalid_response', 'Uniswap quote response is missing expected output amount.');
      }
      const expectedOutput = parsePositiveBigInt(String(expectedRaw), 'uniswap_invalid_response', 'Expected quote output');
      const slippagePercent = Number(quoteObj.slippage ?? input.slippageTolerance ?? 0);
      if (!Number.isFinite(slippagePercent) || slippagePercent < 0 || slippagePercent > 100) {
        throw new UniswapTreasuryError(502, 'uniswap_invalid_response', 'Uniswap quote returned an invalid slippage percentage.');
      }
      const slippageBps = Math.round(slippagePercent * 100);
      const explicitMinRaw = outputObj.minAmount ?? quoteObj.minAmountOut;
      const minimumOutput = explicitMinRaw !== undefined
        ? parsePositiveBigInt(String(explicitMinRaw), 'uniswap_invalid_response', 'Minimum quote output')
        : expectedOutput - (expectedOutput * BigInt(slippageBps)) / 10_000n;

      const nowSeconds = Math.floor(Date.now() / 1000);
      const issuedAt = Number.isSafeInteger(Number(quoteObj.issuedAt)) ? Number(quoteObj.issuedAt) : nowSeconds;
      const rawExpiry = quoteObj.expiresAt ?? quoteObj.deadline;
      const expiresAt = rawExpiry !== undefined && Number.isSafeInteger(Number(rawExpiry))
        ? Number(rawExpiry)
        : issuedAt + defaultQuoteTtlSeconds;

      return {
        routing,
        quoteId: typeof quoteObj.quoteId === 'string' ? quoteObj.quoteId : `quote-${issuedAt}`,
        issuedAt,
        expiresAt,
        expectedOutput,
        minimumOutput,
        slippageBps,
        ...(payload.permitData && typeof payload.permitData === 'object' ? { permitData: payload.permitData as Record<string, unknown> } : {}),
        raw: quoteObj,
      };
    },

    async createSwap(input) {
      const payload = await postJson('/swap', {
        quote: input.quote,
        ...(input.signature ? { signature: input.signature } : {}),
        ...(input.permitData ? { permitData: input.permitData } : {}),
        ...(input.simulateTransaction !== undefined ? { simulateTransaction: input.simulateTransaction } : {}),
      });
      const swap = parseApiTxPayload(payload.swap, 'swap');
      if (!swap) {
        throw new UniswapTreasuryError(502, 'uniswap_invalid_response', 'Uniswap /swap response did not return a transaction payload.');
      }
      return { swap };
    },
  };
}

export interface ConstrainedSignerPolicy {
  allowedChainIds: number[];
  allowedNetworks: string[];
  allowedTokens: string[];
  allowedRecipients: string[];
  allowedContracts: string[];
  budgetCents: number;
  maxTxValueWei: bigint;
  maxSlippageBps: number;
}

export interface EvmTransactionReceipt {
  transactionHash: `0x${string}`;
  blockNumber: bigint;
  status: 'success' | 'reverted';
  gasUsed: bigint;
  effectiveGasPrice: bigint;
}

export interface ConstrainedEvmRpcClient {
  getBalance(tokenAddress: `0x${string}`, walletAddress: `0x${string}`): Promise<bigint>;
  getAllowance(tokenAddress: `0x${string}`, ownerAddress: `0x${string}`, spenderAddress: `0x${string}`): Promise<bigint>;
  sendTransaction(tx: EvmTxPayload): Promise<`0x${string}`>;
  waitForReceipt(txHash: `0x${string}`): Promise<EvmTransactionReceipt>;
  signTypedData?(typedData: Record<string, unknown>): Promise<`0x${string}`>;
}

export interface ConstrainedSpendTransaction {
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
  chainId: number;
  network: string;
  token: string;
  recipient: string;
  amountCents: number;
  paymentId: string;
  source: 'earned' | 'prefunded-capital';
}

export interface ConstrainedApprovalTransaction {
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
  chainId: number;
  token: string;
}

export interface ConfirmedEvmTxResult {
  txHash: `0x${string}`;
  blockNumber: bigint;
  status: 'success';
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  feeWei: bigint;
}

export interface ConstrainedEvmSigner {
  readonly address: `0x${string}`;
  readonly chainId: number;
  readonly network: string;
  getBalance(tokenAddress: `0x${string}`): Promise<bigint>;
  getAllowance(tokenAddress: `0x${string}`, spenderAddress: `0x${string}`): Promise<bigint>;
  signPermit2TypedData(permitData: Record<string, unknown>, context: { chainId: number; spender: string; token: string }): Promise<`0x${string}`>;
  sendConstrainedApproval(tx: ConstrainedApprovalTransaction): Promise<ConfirmedEvmTxResult>;
  sendConstrainedTransaction(tx: ConstrainedSpendTransaction): Promise<ConfirmedEvmTxResult>;
  toJSON(): { address: `0x${string}`; chainId: number; network: string };
}

function createViemRpcClient(options: {
  account: ReturnType<typeof privateKeyToAccount>;
  chainId: number;
  network: string;
  rpcUrl: string;
}): ConstrainedEvmRpcClient {
  const safeUrl = assertHttpsUrl(options.rpcUrl, 'EVM RPC URL');
  const chain = resolveViemChain(options.chainId, safeUrl, options.network);
  const publicClient = createPublicClient({ chain, transport: http(safeUrl) });
  const walletClient = createWalletClient({ account: options.account, chain, transport: http(safeUrl) });

  return {
    async getBalance(tokenAddress, walletAddress) {
      if (tokenAddress.toLowerCase() === ZERO_ADDRESS) {
        return await publicClient.getBalance({ address: walletAddress });
      }
      return await publicClient.readContract({
        address: tokenAddress,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [walletAddress],
      });
    },
    async getAllowance(tokenAddress, ownerAddress, spenderAddress) {
      if (tokenAddress.toLowerCase() === ZERO_ADDRESS) return maxUint256;
      return await publicClient.readContract({
        address: tokenAddress,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [ownerAddress, spenderAddress],
      });
    },
    async sendTransaction(tx) {
      return await walletClient.sendTransaction({
        account: options.account,
        chain,
        to: tx.to,
        data: tx.data,
        value: tx.value,
      });
    },
    async waitForReceipt(txHash) {
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      return {
        transactionHash: receipt.transactionHash,
        blockNumber: receipt.blockNumber,
        status: receipt.status,
        gasUsed: receipt.gasUsed,
        effectiveGasPrice: receipt.effectiveGasPrice,
      };
    },
  };
}

export function createConstrainedEvmSigner(options: {
  privateKey: `0x${string}`;
  chainId: number;
  network: string;
  rpcUrl?: string | undefined;
  policy: ConstrainedSignerPolicy;
  rpcClient?: ConstrainedEvmRpcClient | undefined;
}): ConstrainedEvmSigner {
  if (!privateKeyRegex.test(options.privateKey)) {
    throw new UniswapTreasuryError(400, 'invalid_signer_key', 'Operating wallet private key format is invalid.');
  }
  if (!Number.isSafeInteger(options.chainId) || options.chainId <= 0) {
    throw new UniswapTreasuryError(400, 'invalid_chain_id', 'Operating wallet chainId must be a positive integer.');
  }
  if (!options.rpcClient && !options.rpcUrl) {
    throw new UniswapTreasuryError(400, 'rpc_url_required', 'Operating wallet requires an HTTPS RPC URL when no RPC client is injected.');
  }
  // Keep private key strictly inside viem's local account closure.
  const account = privateKeyToAccount(options.privateKey);
  const rpcClient = options.rpcClient ?? createViemRpcClient({
    account,
    chainId: options.chainId,
    network: options.network,
    rpcUrl: options.rpcUrl!,
  });

  const seenPaymentIds = new Set<string>();
  let cumulativeCents = 0;

  function assertChainAllowed(chainId: number): void {
    if (chainId !== options.chainId || !options.policy.allowedChainIds.includes(chainId)) {
      throw new UniswapTreasuryError(403, 'chain_not_allowed', `Chain ${chainId} is not permitted by operating signer policy.`);
    }
  }

  async function broadcastAndConfirm(tx: EvmTxPayload): Promise<ConfirmedEvmTxResult> {
    const txHash = await rpcClient.sendTransaction(tx);
    if (!isTxHash(txHash)) {
      throw new UniswapTreasuryError(502, 'invalid_tx_hash', 'RPC client did not return a valid transaction hash.');
    }
    const receipt = await rpcClient.waitForReceipt(txHash);
    if (receipt.status !== 'success') {
      throw new UniswapTreasuryError(502, 'transaction_reverted', 'The EVM transaction reverted on-chain.');
    }
    return {
      txHash: receipt.transactionHash,
      blockNumber: receipt.blockNumber,
      status: 'success',
      gasUsed: receipt.gasUsed,
      effectiveGasPrice: receipt.effectiveGasPrice,
      feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
    };
  }

  const signer: ConstrainedEvmSigner & { [key: symbol]: () => unknown } = {
    get address() { return account.address; },
    get chainId() { return options.chainId; },
    get network() { return options.network; },

    async getBalance(tokenAddress) {
      if (!isEvmAddress(tokenAddress)) {
        throw new UniswapTreasuryError(400, 'invalid_token_address', 'Token address must be a valid 20-byte hex address.');
      }
      return await rpcClient.getBalance(tokenAddress, account.address);
    },

    async getAllowance(tokenAddress, spenderAddress) {
      if (!isEvmAddress(tokenAddress) || !isEvmAddress(spenderAddress)) {
        throw new UniswapTreasuryError(400, 'invalid_address', 'Token and spender addresses must be valid 20-byte hex addresses.');
      }
      return await rpcClient.getAllowance(tokenAddress, account.address, spenderAddress);
    },

    async signPermit2TypedData(permitData, context) {
      assertChainAllowed(context.chainId);
      if (!matchesPolicyIdentifier(options.policy.allowedContracts, context.spender)) {
        throw new UniswapTreasuryError(403, 'contract_not_allowed', 'Permit2 spender is not on the approved contract allowlist.');
      }
      if (!matchesPolicyIdentifier(options.policy.allowedTokens, context.token)) {
        throw new UniswapTreasuryError(403, 'token_not_allowed', 'Permit2 token is not on the approved token allowlist.');
      }
      if (rpcClient.signTypedData) return await rpcClient.signTypedData(permitData);
      return await account.signTypedData(permitData as Parameters<typeof account.signTypedData>[0]);
    },

    async sendConstrainedApproval(tx) {
      assertChainAllowed(tx.chainId);
      if (!isEvmAddress(tx.to) || !isHexBytes(tx.data)) {
        throw new UniswapTreasuryError(400, 'invalid_tx_payload', 'Approval transaction target or calldata is invalid.');
      }
      if (!matchesPolicyIdentifier(options.policy.allowedTokens, tx.token)
          || (!matchesPolicyIdentifier(options.policy.allowedTokens, tx.to) && !matchesPolicyIdentifier(options.policy.allowedContracts, tx.to))) {
        throw new UniswapTreasuryError(403, 'contract_not_allowed', 'Approval target is not permitted by operating signer policy.');
      }
      if (tx.value !== 0n) {
        throw new UniswapTreasuryError(403, 'tx_value_exceeded', 'ERC-20 approval transactions must carry zero native value.');
      }
      return await broadcastAndConfirm({ to: tx.to, data: tx.data, value: tx.value, chainId: tx.chainId });
    },

    async sendConstrainedTransaction(tx) {
      assertChainAllowed(tx.chainId);
      if (!isEvmAddress(tx.to) || !isHexBytes(tx.data)) {
        throw new UniswapTreasuryError(400, 'invalid_tx_payload', 'Transaction target or calldata is invalid.');
      }
      if (tx.value < 0n || tx.value > options.policy.maxTxValueWei) {
        throw new UniswapTreasuryError(403, 'tx_value_exceeded', 'Transaction native value exceeds constrained signer cap.');
      }

      const normalizedToken = options.policy.allowedTokens.find((item) => matchesPolicyIdentifier([item], tx.token)) ?? tx.token;
      const normalizedRecipient = options.policy.allowedRecipients.find((item) => matchesPolicyIdentifier([item], tx.recipient)) ?? tx.recipient;

      const auth = authorizeOperatingSpend({
        source: tx.source,
        network: tx.network,
        token: normalizedToken,
        recipient: normalizedRecipient,
        amountCents: tx.amountCents,
        cumulativeCents,
        budgetCents: options.policy.budgetCents,
        allowedNetworks: options.policy.allowedNetworks,
        allowedTokens: options.policy.allowedTokens,
        allowedRecipients: options.policy.allowedRecipients,
        paymentId: tx.paymentId,
        seenPaymentIds: Array.from(seenPaymentIds),
      });
      if (!auth.allowed) {
        throw new UniswapTreasuryError(auth.code === 'duplicate_payment' ? 409 : 403, auth.code, `Operating signer rejected transaction (${auth.code}).`);
      }

      const targetAllowed = matchesPolicyIdentifier(options.policy.allowedContracts, tx.to)
        || matchesPolicyIdentifier(options.policy.allowedRecipients, tx.to);
      if (!targetAllowed) {
        throw new UniswapTreasuryError(403, 'contract_not_allowed', 'Transaction destination is not on the approved contract or recipient allowlist.');
      }

      const confirmed = await broadcastAndConfirm({ to: tx.to, data: tx.data, value: tx.value, chainId: tx.chainId });
      seenPaymentIds.add(tx.paymentId);
      cumulativeCents += tx.amountCents;
      return confirmed;
    },

    toJSON() {
      return { address: account.address, chainId: options.chainId, network: options.network };
    },

    [Symbol.for('nodejs.util.inspect.custom')]() {
      return { address: account.address, chainId: options.chainId, network: options.network };
    },
  };

  return Object.freeze(signer);
}

export interface UniswapTreasuryPolicy extends ConstrainedSignerPolicy {
  maxQuoteAgeSeconds: number;
}

export interface ProviderDeliveryVerifier {
  verifyDelivery(input: {
    invoiceId: string;
    providerId: string;
    txHash: `0x${string}`;
    recipient: `0x${string}`;
    token: `0x${string}`;
    amountUnits: string;
  }): Promise<{ delivered: boolean; resourceRef?: string | undefined; verifiedAt: string }>;
}

/** Builds a provider receipt verifier that requires an exact invoice/transaction match over HTTPS. */
export function createProviderDeliveryVerifierFromEnvironment(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): ProviderDeliveryVerifier | undefined {
  const endpoint = env.UNISWAP_PROVIDER_DELIVERY_VERIFY_URL?.trim();
  const token = env.UNISWAP_PROVIDER_DELIVERY_VERIFY_TOKEN?.trim();
  if (!endpoint && !token) return undefined;
  if (!endpoint || !token) throw new UniswapTreasuryError(500, 'provider_verifier_env_incomplete', 'Provider delivery verification requires both endpoint and bearer token.');
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new UniswapTreasuryError(500, 'provider_verifier_url_invalid', 'Provider delivery verification endpoint must be a valid HTTPS URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new UniswapTreasuryError(500, 'provider_verifier_url_invalid', 'Provider delivery verification endpoint must use HTTPS and contain no credentials, query, or fragment.');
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
        if (!response.ok) return { delivered: false, verifiedAt: '' };
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) return { delivered: false, verifiedAt: '' };
        const receipt = body as Record<string, unknown>;
        const allowedKeys = new Set(['invoiceId', 'providerId', 'txHash', 'recipient', 'token', 'amountUnits', 'delivered', 'resourceRef', 'verifiedAt']);
        if (Object.keys(receipt).some((key) => !allowedKeys.has(key))) return { delivered: false, verifiedAt: '' };
        const exactMatch = receipt.invoiceId === input.invoiceId
          && receipt.providerId === input.providerId
          && receipt.txHash === input.txHash
          && receipt.recipient === input.recipient
          && receipt.token === input.token
          && receipt.amountUnits === input.amountUnits;
        const verifiedTime = typeof receipt.verifiedAt === 'string' ? Date.parse(receipt.verifiedAt) : Number.NaN;
        const resourceRef = typeof receipt.resourceRef === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(receipt.resourceRef) ? receipt.resourceRef : undefined;
        if (receipt.delivered !== true || !exactMatch || !resourceRef || !Number.isFinite(verifiedTime) || verifiedTime > Date.now() + 5 * 60_000) {
          return { delivered: false, verifiedAt: '' };
        }
        return { delivered: true, resourceRef, verifiedAt: new Date(verifiedTime).toISOString() };
      } catch {
        return { delivered: false, verifiedAt: '' };
      }
    },
  };
}

export interface ExecuteSwapInput {
  paymentId: string;
  chainId: number;
  network: string;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountIn: string;
  amountCents: number;
  source: 'earned' | 'prefunded-capital';
  maxSlippageBps: number;
  feeCents?: number | undefined;
}

export interface PayProviderInvoiceInput {
  invoiceId: string;
  paymentId: string;
  providerId: string;
  network: string;
  chainId: number;
  token: `0x${string}`;
  recipient: `0x${string}`;
  amountUnits: string;
  amountCents: number;
  source: 'earned' | 'prefunded-capital';
  resourceDescription: string;
  feeCents?: number | undefined;
}

export interface BridgeTransferRecord {
  bridgeId: string;
  sourceNetwork: string;
  destinationNetwork: string;
  asset: string;
  destinationAddress: `0x${string}`;
  expectedAmountCents: number;
  actualAmountCents: number;
  destinationCreditedCents: number;
  status: BridgeStatus;
  txHash?: `0x${string}` | undefined;
  updatedAt: string;
}

export interface UniswapTreasuryService {
  getStatus(): {
    address: `0x${string}`;
    chainId: number;
    network: string;
    allowedChainIds: number[];
    allowedNetworks: string[];
    allowedTokens: string[];
    allowedRecipients: string[];
    allowedContracts: string[];
    budgetCents: number;
    maxSlippageBps: number;
  };
  requestQuote(input: {
    chainId: number;
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: string;
    maxSlippageBps: number;
  }): Promise<{
    routing: string;
    quoteId: string;
    issuedAt: number;
    expiresAt: number;
    expectedOutput: string;
    minimumOutput: string;
    slippageBps: number;
    balanceIn: string;
    sufficientBalance: boolean;
    needsApproval: boolean;
  }>;
  executeSwap(input: ExecuteSwapInput): Promise<{
    status: 'confirmed';
    paymentId: string;
    routing: string;
    quoteId: string;
    approvalTxHash?: `0x${string}` | undefined;
    swapTxHash: `0x${string}`;
    blockNumber: string;
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: string;
    outputDelta: bigint;
    feeCents: number;
  }>;
  payProviderInvoice(input: PayProviderInvoiceInput): Promise<{
    status: 'confirmed';
    invoiceId: string;
    paymentId: string;
    providerId: string;
    txHash: `0x${string}`;
    blockNumber: string;
    amountCents: number;
    source: 'earned' | 'prefunded-capital';
    delivery: { delivered: boolean; resourceRef?: string | undefined; verifiedAt: string };
  }>;
  recordPrefundedWorkingCapital(input: {
    capitalId: string;
    network: string;
    asset: string;
    amountCents: number;
    txHash?: `0x${string}` | undefined;
  }): { capitalId: string; earnedRevenue: number; operatingCapital: number };
  recordEarnedAllocation(input: {
    allocationId: string;
    network: string;
    asset: string;
    amountCents: number;
  }): { allocationId: string; earnedRevenue: number; operatingCapital: number };
  recordBridgeTransfer(input: {
    bridgeId: string;
    sourceNetwork: string;
    destinationNetwork: string;
    asset: string;
    destinationAddress: `0x${string}`;
    expectedAmountCents: number;
  }): BridgeTransferRecord;
  reconcileBridgeTransfer(input: {
    bridgeId: string;
    status: BridgeStatus;
    actualRecipient: `0x${string}`;
    actualAsset: string;
    actualAmountCents: number;
    txHash?: `0x${string}` | undefined;
  }): BridgeTransferRecord;
  getReconciliation(): {
    address: `0x${string}`;
    chainId: number;
    network: string;
    earnedRevenueCents: number;
    prefundedWorkingCapitalCents: number;
    customerLiabilitiesCents: number;
    providerExpensesCents: number;
    swapPrincipalCents: number;
    feesCents: number;
    netOperatingPositionCents: number;
    budgetCapCents: number;
    cumulativeSpendCents: number;
    remainingBudgetCents: number;
    swapsCount: number;
    providerPaymentsCount: number;
    bridgePendingCents: number;
    bridgeFailedCents: number;
    bridgeConfirmedCents: number;
    swaps: Array<Record<string, unknown>>;
    providerPayments: Array<Record<string, unknown>>;
    bridges: BridgeTransferRecord[];
    capitalEntries: Array<Record<string, unknown>>;
  };
}

export function createUniswapTreasuryService(options: {
  tradingClient: UniswapTradingApiClient;
  signer: ConstrainedEvmSigner;
  policy: UniswapTreasuryPolicy;
  providerVerifier?: ProviderDeliveryVerifier | undefined;
  now?: (() => number) | undefined;
}): UniswapTreasuryService {
  const nowFn = options.now ?? (() => Math.floor(Date.now() / 1000));
  const seenPaymentIds = new Set<string>();
  const seenCapitalIds = new Set<string>();
  const seenAllocationIds = new Set<string>();
  const bridges = new Map<string, BridgeTransferRecord>();
  const ledgerEntries: OperatingLedgerEntry[] = [];
  const swaps: Array<Record<string, unknown>> = [];
  const providerPayments: Array<Record<string, unknown>> = [];
  const capitalEntries: Array<Record<string, unknown>> = [];
  let cumulativeSpendCents = 0;

  function validateSwapInputs(input: {
    chainId: number;
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: string;
    maxSlippageBps: number;
  }): bigint {
    if (!options.policy.allowedChainIds.includes(input.chainId) || input.chainId !== options.signer.chainId) {
      throw new UniswapTreasuryError(403, 'chain_not_allowed', 'Swap chain is not permitted by operating policy.');
    }
    if (!isEvmAddress(input.tokenIn) || !isEvmAddress(input.tokenOut)) {
      throw new UniswapTreasuryError(400, 'invalid_token_address', 'Swap tokens must be valid EVM addresses.');
    }
    if (!matchesPolicyIdentifier(options.policy.allowedTokens, input.tokenIn)
        || !matchesPolicyIdentifier(options.policy.allowedTokens, input.tokenOut)) {
      throw new UniswapTreasuryError(403, 'token_not_allowed', 'One or more swap tokens are not on the approved allowlist.');
    }
    if (input.tokenIn.toLowerCase() === input.tokenOut.toLowerCase()) {
      throw new UniswapTreasuryError(400, 'identical_swap_tokens', 'tokenIn and tokenOut must differ.');
    }
    if (!Number.isInteger(input.maxSlippageBps) || input.maxSlippageBps < 0 || input.maxSlippageBps > options.policy.maxSlippageBps) {
      throw new UniswapTreasuryError(403, 'slippage_exceeded', 'Requested slippage exceeds maximum allowed treasury slippage.');
    }
    return parsePositiveBigInt(input.amountIn, 'invalid_amount', 'amountIn');
  }

  return {
    getStatus() {
      return {
        address: options.signer.address,
        chainId: options.signer.chainId,
        network: options.signer.network,
        allowedChainIds: [...options.policy.allowedChainIds],
        allowedNetworks: [...options.policy.allowedNetworks],
        allowedTokens: [...options.policy.allowedTokens],
        allowedRecipients: [...options.policy.allowedRecipients],
        allowedContracts: [...options.policy.allowedContracts],
        budgetCents: options.policy.budgetCents,
        maxSlippageBps: options.policy.maxSlippageBps,
        providerDeliveryVerificationConfigured: Boolean(options.providerVerifier),
      };
    },

    async requestQuote(input) {
      const amountInWei = validateSwapInputs(input);
      const quote = await options.tradingClient.getQuote({
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        tokenInChainId: input.chainId,
        tokenOutChainId: input.chainId,
        type: 'EXACT_INPUT',
        amount: amountInWei.toString(),
        swapper: options.signer.address,
        slippageTolerance: input.maxSlippageBps / 100,
      });
      const nowSec = nowFn();
      const quoteAuth = validateSwapQuote({
        issuedAt: quote.issuedAt,
        expiresAt: quote.expiresAt,
        expectedOutput: quote.expectedOutput,
        minimumOutput: quote.minimumOutput,
        now: nowSec,
        maxSlippageBps: input.maxSlippageBps,
      });
      if (!quoteAuth.allowed) {
        throw new UniswapTreasuryError(422, quoteAuth.code, `Uniswap quote failed policy check (${quoteAuth.code}).`);
      }
      if (quote.expiresAt - quote.issuedAt > options.policy.maxQuoteAgeSeconds) {
        throw new UniswapTreasuryError(422, 'quote_ttl_exceeded', 'Uniswap quote lifetime exceeds maximum allowed policy window.');
      }

      const [balanceIn, approvalInfo] = await Promise.all([
        options.signer.getBalance(input.tokenIn),
        input.tokenIn.toLowerCase() === ZERO_ADDRESS
          ? Promise.resolve({ approval: null, cancel: null })
          : options.tradingClient.checkApproval({
            walletAddress: options.signer.address,
            token: input.tokenIn,
            chainId: input.chainId,
            amount: amountInWei.toString(),
            tokenOut: input.tokenOut,
            tokenOutChainId: input.chainId,
          }),
      ]);

      return {
        routing: quote.routing,
        quoteId: quote.quoteId,
        issuedAt: quote.issuedAt,
        expiresAt: quote.expiresAt,
        expectedOutput: quote.expectedOutput.toString(),
        minimumOutput: quote.minimumOutput.toString(),
        slippageBps: quote.slippageBps,
        balanceIn: balanceIn.toString(),
        sufficientBalance: balanceIn >= amountInWei,
        needsApproval: approvalInfo.approval !== null,
      };
    },

    async executeSwap(input) {
      if (!input.paymentId || seenPaymentIds.has(input.paymentId)) {
        throw new UniswapTreasuryError(409, 'duplicate_payment', 'This operating swap paymentId has already been executed.');
      }
      const amountInWei = validateSwapInputs(input);

      const preSpend = authorizeOperatingSpend({
        source: input.source,
        network: input.network,
        token: options.policy.allowedTokens.find((t) => matchesPolicyIdentifier([t], input.tokenIn)) ?? input.tokenIn,
        recipient: options.policy.allowedRecipients.find((r) => matchesPolicyIdentifier([r], options.signer.address)) ?? options.signer.address,
        amountCents: input.amountCents,
        cumulativeCents: cumulativeSpendCents,
        budgetCents: options.policy.budgetCents,
        allowedNetworks: options.policy.allowedNetworks,
        allowedTokens: options.policy.allowedTokens,
        allowedRecipients: options.policy.allowedRecipients,
        paymentId: input.paymentId,
        seenPaymentIds: Array.from(seenPaymentIds),
      });
      if (!preSpend.allowed) {
        throw new UniswapTreasuryError(preSpend.code === 'duplicate_payment' ? 409 : 403, preSpend.code, `Operating spend policy rejected swap (${preSpend.code}).`);
      }

      const balanceIn = await options.signer.getBalance(input.tokenIn);
      if (balanceIn < amountInWei) {
        throw new UniswapTreasuryError(422, 'insufficient_balance', 'Operating wallet tokenIn balance is insufficient for swap.');
      }

      const quote = await options.tradingClient.getQuote({
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        tokenInChainId: input.chainId,
        tokenOutChainId: input.chainId,
        type: 'EXACT_INPUT',
        amount: amountInWei.toString(),
        swapper: options.signer.address,
        slippageTolerance: input.maxSlippageBps / 100,
      });

      const nowSec = nowFn();
      const quoteAuth = validateSwapQuote({
        issuedAt: quote.issuedAt,
        expiresAt: quote.expiresAt,
        expectedOutput: quote.expectedOutput,
        minimumOutput: quote.minimumOutput,
        now: nowSec,
        maxSlippageBps: input.maxSlippageBps,
      });
      if (!quoteAuth.allowed) {
        throw new UniswapTreasuryError(422, quoteAuth.code, `Uniswap quote rejected (${quoteAuth.code}).`);
      }

      let approvalTxHash: `0x${string}` | undefined;
      if (input.tokenIn.toLowerCase() !== ZERO_ADDRESS) {
        const approvalInfo = await options.tradingClient.checkApproval({
          walletAddress: options.signer.address,
          token: input.tokenIn,
          chainId: input.chainId,
          amount: amountInWei.toString(),
          tokenOut: input.tokenOut,
          tokenOutChainId: input.chainId,
        });
        if (approvalInfo.cancel) {
          await options.signer.sendConstrainedApproval({
            ...approvalInfo.cancel,
            token: input.tokenIn,
          });
        }
        if (approvalInfo.approval) {
          const approvalReceipt = await options.signer.sendConstrainedApproval({
            ...approvalInfo.approval,
            token: input.tokenIn,
          });
          approvalTxHash = approvalReceipt.txHash;
        }
      }

      let permitSignature: `0x${string}` | undefined;
      if (quote.permitData) {
        const spender = typeof quote.permitData.spender === 'string'
          ? quote.permitData.spender
          : options.policy.allowedContracts[0] ?? '';
        permitSignature = await options.signer.signPermit2TypedData(quote.permitData, {
          chainId: input.chainId,
          spender,
          token: input.tokenIn,
        });
      }

      const swapPayload = await options.tradingClient.createSwap({
        quote: quote.raw,
        ...(permitSignature ? { signature: permitSignature } : {}),
        ...(quote.permitData ? { permitData: quote.permitData } : {}),
        simulateTransaction: true,
      });

      const currentAllowance = input.tokenIn.toLowerCase() === ZERO_ADDRESS
        ? amountInWei
        : await options.signer.getAllowance(input.tokenIn, swapPayload.swap.to);

      const executionAuth = authorizeSwapExecution({
        chainId: swapPayload.swap.chainId,
        allowedChainIds: options.policy.allowedChainIds,
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        allowedTokens: options.policy.allowedTokens,
        amountIn: amountInWei,
        balance: balanceIn,
        allowance: currentAllowance,
        requiresApproval: approvalTxHash !== undefined,
        recipient: options.signer.address,
        allowedRecipients: options.policy.allowedRecipients,
        targetContract: swapPayload.swap.to,
        allowedContracts: options.policy.allowedContracts,
        issuedAt: quote.issuedAt,
        expiresAt: quote.expiresAt,
        now: nowSec,
        expectedOutput: quote.expectedOutput,
        minimumOutput: quote.minimumOutput,
        maxSlippageBps: input.maxSlippageBps,
        source: input.source,
        amountCents: input.amountCents,
        cumulativeCents: cumulativeSpendCents,
        budgetCents: options.policy.budgetCents,
        paymentId: input.paymentId,
        seenPaymentIds: Array.from(seenPaymentIds),
        network: input.network,
        allowedNetworks: options.policy.allowedNetworks,
      });
      if (!executionAuth.allowed) {
        throw new UniswapTreasuryError(403, executionAuth.code, `Swap execution blocked by policy (${executionAuth.code}).`);
      }

      const outputBefore = await options.signer.getBalance(input.tokenOut);
      const confirmed = await options.signer.sendConstrainedTransaction({
        to: swapPayload.swap.to,
        data: swapPayload.swap.data,
        value: swapPayload.swap.value,
        chainId: swapPayload.swap.chainId,
        network: input.network,
        token: input.tokenIn,
        recipient: options.signer.address,
        amountCents: input.amountCents,
        paymentId: input.paymentId,
        source: input.source,
      });
      const outputAfter = await options.signer.getBalance(input.tokenOut);
      const outputDelta = outputAfter - outputBefore;
      if (outputDelta < quote.minimumOutput) {
        throw new UniswapTreasuryError(502, 'swap_output_below_minimum', 'Verified post-swap output balance delta is below minimumOutput.');
      }

      const feeCents = input.feeCents ?? 0;
      seenPaymentIds.add(input.paymentId);
      cumulativeSpendCents += input.amountCents;
      ledgerEntries.push({
        source: input.source,
        kind: 'swap',
        amountCents: input.amountCents,
        feeCents,
      });
      const record = {
        paymentId: input.paymentId,
        routing: quote.routing,
        quoteId: quote.quoteId,
        chainId: input.chainId,
        network: input.network,
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        amountIn: amountInWei.toString(),
        outputDelta: outputDelta.toString(),
        amountCents: input.amountCents,
        feeCents,
        source: input.source,
        ...(approvalTxHash ? { approvalTxHash } : {}),
        swapTxHash: confirmed.txHash,
        blockNumber: confirmed.blockNumber.toString(),
        timestamp: new Date(nowSec * 1000).toISOString(),
      };
      swaps.push(record);

      return {
        status: 'confirmed',
        paymentId: input.paymentId,
        routing: quote.routing,
        quoteId: quote.quoteId,
        ...(approvalTxHash ? { approvalTxHash } : {}),
        swapTxHash: confirmed.txHash,
        blockNumber: confirmed.blockNumber.toString(),
        tokenIn: input.tokenIn,
        tokenOut: input.tokenOut,
        amountIn: amountInWei.toString(),
        outputDelta,
        feeCents,
      };
    },

    async payProviderInvoice(input) {
      if (!input.paymentId || seenPaymentIds.has(input.paymentId)) {
        throw new UniswapTreasuryError(409, 'duplicate_payment', 'This provider paymentId has already been executed.');
      }
      if (!options.providerVerifier) {
        throw new UniswapTreasuryError(
          503,
          'provider_delivery_verifier_required',
          'Provider delivery verification is required before any invoice payment can be sent.',
        );
      }
      if (!isEvmAddress(input.token) || !isEvmAddress(input.recipient)) {
        throw new UniswapTreasuryError(400, 'invalid_address', 'Provider payment token and recipient must be valid EVM addresses.');
      }
      if (input.chainId !== options.signer.chainId || !options.policy.allowedChainIds.includes(input.chainId)) {
        throw new UniswapTreasuryError(403, 'chain_not_allowed', 'Provider payment chain is not allowed by operating policy.');
      }
      const amountUnits = parsePositiveBigInt(input.amountUnits, 'invalid_amount', 'amountUnits');

      const auth = authorizeOperatingSpend({
        source: input.source,
        network: input.network,
        token: options.policy.allowedTokens.find((t) => matchesPolicyIdentifier([t], input.token)) ?? input.token,
        recipient: options.policy.allowedRecipients.find((r) => matchesPolicyIdentifier([r], input.recipient)) ?? input.recipient,
        amountCents: input.amountCents,
        cumulativeCents: cumulativeSpendCents,
        budgetCents: options.policy.budgetCents,
        allowedNetworks: options.policy.allowedNetworks,
        allowedTokens: options.policy.allowedTokens,
        allowedRecipients: options.policy.allowedRecipients,
        paymentId: input.paymentId,
        seenPaymentIds: Array.from(seenPaymentIds),
      });
      if (!auth.allowed) {
        throw new UniswapTreasuryError(auth.code === 'duplicate_payment' ? 409 : 403, auth.code, `Operating policy rejected provider payment (${auth.code}).`);
      }

      const balance = await options.signer.getBalance(input.token);
      if (balance < amountUnits) {
        throw new UniswapTreasuryError(422, 'insufficient_balance', 'Operating wallet balance is insufficient for provider invoice.');
      }

      const isNative = input.token.toLowerCase() === ZERO_ADDRESS;
      const txPayload: ConstrainedSpendTransaction = isNative
        ? {
          to: input.recipient,
          data: '0x',
          value: amountUnits,
          chainId: input.chainId,
          network: input.network,
          token: input.token,
          recipient: input.recipient,
          amountCents: input.amountCents,
          paymentId: input.paymentId,
          source: input.source,
        }
        : {
          to: input.token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [input.recipient, amountUnits],
          }),
          value: 0n,
          chainId: input.chainId,
          network: input.network,
          token: input.token,
          recipient: input.recipient,
          amountCents: input.amountCents,
          paymentId: input.paymentId,
          source: input.source,
        };

      const confirmed = await options.signer.sendConstrainedTransaction(txPayload);
      const delivery = await options.providerVerifier.verifyDelivery({
        invoiceId: input.invoiceId,
        providerId: input.providerId,
        txHash: confirmed.txHash,
        recipient: input.recipient,
        token: input.token,
        amountUnits: amountUnits.toString(),
      });

      if (!delivery.delivered) {
        throw new UniswapTreasuryError(502, 'provider_delivery_unverified', 'Provider payment confirmed on-chain, but service delivery could not be verified.');
      }

      const feeCents = input.feeCents ?? 0;
      seenPaymentIds.add(input.paymentId);
      cumulativeSpendCents += input.amountCents;
      ledgerEntries.push({
        source: input.source,
        kind: 'provider_payment',
        amountCents: input.amountCents,
        feeCents,
      });

      const paymentRecord = {
        invoiceId: input.invoiceId,
        paymentId: input.paymentId,
        providerId: input.providerId,
        network: input.network,
        chainId: input.chainId,
        token: input.token,
        recipient: input.recipient,
        amountUnits: amountUnits.toString(),
        amountCents: input.amountCents,
        feeCents,
        source: input.source,
        resourceDescription: input.resourceDescription,
        txHash: confirmed.txHash,
        blockNumber: confirmed.blockNumber.toString(),
        delivery,
      };
      providerPayments.push(paymentRecord);

      return {
        status: 'confirmed',
        invoiceId: input.invoiceId,
        paymentId: input.paymentId,
        providerId: input.providerId,
        txHash: confirmed.txHash,
        blockNumber: confirmed.blockNumber.toString(),
        amountCents: input.amountCents,
        source: input.source,
        delivery,
      };
    },

    recordPrefundedWorkingCapital(input) {
      if (!input.capitalId || seenCapitalIds.has(input.capitalId)) {
        throw new UniswapTreasuryError(409, 'duplicate_capital_entry', 'This working capital entry has already been recorded.');
      }
      const classified = classifyOperatingFunds({ source: 'prefunded-capital', amountMinor: input.amountCents });
      seenCapitalIds.add(input.capitalId);
      ledgerEntries.push({ source: 'prefunded-capital', kind: 'capital_topup', amountCents: input.amountCents });
      capitalEntries.push({
        kind: 'prefunded-capital',
        capitalId: input.capitalId,
        network: input.network,
        asset: input.asset,
        amountCents: input.amountCents,
        ...(input.txHash ? { txHash: input.txHash } : {}),
        recordedAt: new Date(nowFn() * 1000).toISOString(),
      });
      return { capitalId: input.capitalId, ...classified };
    },

    recordEarnedAllocation(input) {
      if (!input.allocationId || seenAllocationIds.has(input.allocationId)) {
        throw new UniswapTreasuryError(409, 'duplicate_allocation', 'This earned operating allocation has already been recorded.');
      }
      const classified = classifyOperatingFunds({ source: 'earned', amountMinor: input.amountCents });
      seenAllocationIds.add(input.allocationId);
      ledgerEntries.push({ source: 'earned', kind: 'allocation', amountCents: input.amountCents });
      capitalEntries.push({
        kind: 'earned-allocation',
        allocationId: input.allocationId,
        network: input.network,
        asset: input.asset,
        amountCents: input.amountCents,
        recordedAt: new Date(nowFn() * 1000).toISOString(),
      });
      return { allocationId: input.allocationId, ...classified };
    },

    recordBridgeTransfer(input) {
      if (!input.bridgeId || bridges.has(input.bridgeId)) {
        throw new UniswapTreasuryError(409, 'duplicate_bridge_id', 'A bridge transfer with this ID already exists.');
      }
      if (!isEvmAddress(input.destinationAddress)) {
        throw new UniswapTreasuryError(400, 'invalid_address', 'Bridge destination address must be a valid EVM address.');
      }
      if (!Number.isSafeInteger(input.expectedAmountCents) || input.expectedAmountCents <= 0) {
        throw new UniswapTreasuryError(400, 'invalid_amount', 'Bridge expectedAmountCents must be a positive integer.');
      }
      // Pending bridges must never credit the destination operating balance.
      const record: BridgeTransferRecord = {
        bridgeId: input.bridgeId,
        sourceNetwork: input.sourceNetwork,
        destinationNetwork: input.destinationNetwork,
        asset: input.asset,
        destinationAddress: input.destinationAddress,
        expectedAmountCents: input.expectedAmountCents,
        actualAmountCents: 0,
        destinationCreditedCents: 0,
        status: 'PENDING',
        updatedAt: new Date(nowFn() * 1000).toISOString(),
      };
      bridges.set(input.bridgeId, record);
      return { ...record };
    },

    reconcileBridgeTransfer(input) {
      const existing = bridges.get(input.bridgeId);
      if (!existing) {
        throw new UniswapTreasuryError(404, 'bridge_not_found', 'Bridge transfer record not found.');
      }
      if (input.status === 'PENDING' || input.status === 'FAILED') {
        const updated: BridgeTransferRecord = {
          ...existing,
          status: input.status,
          actualAmountCents: 0,
          destinationCreditedCents: 0,
          ...(input.txHash ? { txHash: input.txHash } : {}),
          updatedAt: new Date(nowFn() * 1000).toISOString(),
        };
        bridges.set(input.bridgeId, updated);
        return { ...updated };
      }

      const auth = authorizeBridgeCredit({
        status: input.status,
        expectedRecipient: existing.destinationAddress,
        actualRecipient: input.actualRecipient,
        expectedAsset: existing.asset,
        actualAsset: input.actualAsset,
        expectedAmountCents: existing.expectedAmountCents,
        actualAmountCents: input.actualAmountCents,
        ...(input.txHash ? { txHash: input.txHash } : {}),
      });
      if (!auth.allowed) {
        throw new UniswapTreasuryError(422, auth.code, `Bridge reconciliation rejected (${auth.code}); destination not credited.`);
      }

      const confirmed: BridgeTransferRecord = {
        ...existing,
        status: 'CONFIRMED',
        actualAmountCents: input.actualAmountCents,
        destinationCreditedCents: input.actualAmountCents,
        txHash: input.txHash,
        updatedAt: new Date(nowFn() * 1000).toISOString(),
      };
      bridges.set(input.bridgeId, confirmed);
      return { ...confirmed };
    },

    getReconciliation() {
      const summary = summarizeOperatingLedger(ledgerEntries);
      const bridgeList = Array.from(bridges.values()).map((entry) => ({ ...entry }));
      let bridgePendingCents = 0;
      let bridgeFailedCents = 0;
      let bridgeConfirmedCents = 0;
      for (const b of bridgeList) {
        if (b.status === 'PENDING') bridgePendingCents += b.expectedAmountCents;
        else if (b.status === 'FAILED') bridgeFailedCents += b.expectedAmountCents;
        else if (b.status === 'CONFIRMED') bridgeConfirmedCents += b.destinationCreditedCents;
      }

      return {
        address: options.signer.address,
        chainId: options.signer.chainId,
        network: options.signer.network,
        earnedRevenueCents: summary.earnedRevenueCents,
        prefundedWorkingCapitalCents: summary.prefundedWorkingCapitalCents,
        customerLiabilitiesCents: 0,
        providerExpensesCents: summary.providerExpensesCents,
        swapPrincipalCents: summary.swapPrincipalCents,
        feesCents: summary.feesCents,
        netOperatingPositionCents: summary.netOperatingPositionCents,
        budgetCapCents: options.policy.budgetCents,
        cumulativeSpendCents,
        remainingBudgetCents: Math.max(0, options.policy.budgetCents - cumulativeSpendCents),
        swapsCount: swaps.length,
        providerPaymentsCount: providerPayments.length,
        bridgePendingCents,
        bridgeFailedCents,
        bridgeConfirmedCents,
        swaps: swaps.map((item) => ({ ...item })),
        providerPayments: providerPayments.map((item) => ({ ...item })),
        bridges: bridgeList,
        capitalEntries: capitalEntries.map((item) => ({ ...item })),
      };
    },
  };
}

export function createUniswapTreasuryFromEnvironment(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): UniswapTreasuryService | undefined {
  const keys = [
    'UNISWAP_API_KEY',
    'UNISWAP_EVM_RPC_URL',
    'UNISWAP_OPERATING_PRIVATE_KEY',
    'UNISWAP_CHAIN_ID',
    'UNISWAP_NETWORK',
    'UNISWAP_ALLOWED_TOKENS',
    'UNISWAP_ALLOWED_RECIPIENTS',
    'UNISWAP_ALLOWED_CONTRACTS',
    'UNISWAP_BUDGET_CENTS',
  ];
  const anySet = keys.some((key) => Boolean(env[key]?.trim()));
  if (!anySet) return undefined;

  for (const key of keys) {
    if (!env[key]?.trim()) {
      throw new UniswapTreasuryError(500, 'uniswap_env_incomplete', `Missing required Uniswap treasury environment variable: ${key}.`);
    }
  }

  const chainId = Number(env.UNISWAP_CHAIN_ID);
  const budgetCents = Number(env.UNISWAP_BUDGET_CENTS);
  const maxSlippageBps = Number(env.UNISWAP_MAX_SLIPPAGE_BPS ?? '50');
  const maxQuoteAgeSeconds = Number(env.UNISWAP_MAX_QUOTE_AGE_SECONDS ?? '120');
  const maxTxValueWei = BigInt(env.UNISWAP_MAX_TX_VALUE_WEI ?? '100000000000000000');

  const splitList = (raw: string): string[] => raw.split(',').map((s) => s.trim()).filter(Boolean);

  const policy: UniswapTreasuryPolicy = {
    allowedChainIds: [chainId],
    allowedNetworks: [env.UNISWAP_NETWORK!.trim()],
    allowedTokens: splitList(env.UNISWAP_ALLOWED_TOKENS!),
    allowedRecipients: splitList(env.UNISWAP_ALLOWED_RECIPIENTS!),
    allowedContracts: splitList(env.UNISWAP_ALLOWED_CONTRACTS!),
    budgetCents,
    maxTxValueWei,
    maxSlippageBps,
    maxQuoteAgeSeconds,
  };

  const tradingClient = createUniswapTradingApiClient({
    apiKey: env.UNISWAP_API_KEY!.trim(),
    ...(env.UNISWAP_API_BASE_URL?.trim() ? { baseUrl: env.UNISWAP_API_BASE_URL.trim() } : {}),
  });

  const signer = createConstrainedEvmSigner({
    privateKey: env.UNISWAP_OPERATING_PRIVATE_KEY!.trim() as `0x${string}`,
    chainId,
    network: env.UNISWAP_NETWORK!.trim(),
    rpcUrl: env.UNISWAP_EVM_RPC_URL!.trim(),
    policy,
  });

  const providerVerifier = createProviderDeliveryVerifierFromEnvironment(env, fetcher);
  return createUniswapTreasuryService({ tradingClient, signer, policy, ...(providerVerifier ? { providerVerifier } : {}) });
}
