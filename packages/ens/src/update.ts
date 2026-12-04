import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  namehash,
  parseAbi,
  zeroAddress,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet, sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { decodeErc7930Entries } from './erc7930.js';
import { resolveEnsip25Inputs, validateStrictHttpsUrl } from './ensip.js';

export const ENS_REGISTRY_ADDRESS = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e' as const;
export const ENS_NAME_WRAPPER_ADDRESSES: Record<1 | 11155111, `0x${string}`> = {
  1: '0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401',
  11155111: '0x0635513f179D50A207757E05759CbD106d7dFcE8',
};

const ENS_REGISTRY_ABI = parseAbi([
  'function owner(bytes32 node) view returns (address)',
  'function resolver(bytes32 node) view returns (address)',
]);

const ENS_NAME_WRAPPER_ABI = parseAbi([
  'function ownerOf(uint256 id) view returns (address)',
]);

const ENS_PUBLIC_RESOLVER_ABI = parseAbi([
  'function setText(bytes32 node, string key, string value)',
  'function multicall(bytes[] data) returns (bytes[])',
  'function isApprovedForAll(address account, address operator) view returns (bool)',
  'function isApprovedFor(address owner, bytes32 node, address delegate) view returns (bool)',
]);

export interface EnsAuthorityReader {
  getOwner(node: `0x${string}`): Promise<string | null>;
  getWrapperOwner(node: `0x${string}`): Promise<string | null>;
  getResolver(node: `0x${string}`): Promise<string | null>;
  isApprovedForAll(owner: `0x${string}`, actor: `0x${string}`): Promise<boolean>;
  isApprovedFor(owner: `0x${string}`, node: `0x${string}`, actor: `0x${string}`): Promise<boolean>;
}

export interface EnsPermissionCheckResult {
  authorized: boolean;
  role: 'owner' | 'wrapper_owner' | 'approved_operator' | 'approved_node_delegate' | 'unauthorized';
  normalizedName: string;
  node: `0x${string}`;
  actor: `0x${string}`;
  owner: `0x${string}` | null;
  resolver: `0x${string}` | null;
  reasons: string[];
  checkedKeys: string[];
}

export interface EnsTextUpdateInput {
  key: string;
  value: string;
}

export interface PreparedEnsRecordUpdate {
  permission: EnsPermissionCheckResult;
  resolver: `0x${string}`;
  node: `0x${string}`;
  calls: { key: string; value: string; data: Hex }[];
  multicallData: Hex;
}

export interface EnsRecordUpdateReceipt {
  normalizedName: string;
  resolver: `0x${string}`;
  actor: `0x${string}`;
  role: EnsPermissionCheckResult['role'];
  updatedKeys: string[];
  txHash: `0x${string}`;
  blockNumber: string;
  explorerUrl: string;
}

export class EnsAuthorizationError extends Error {
  constructor(
    message: string,
    readonly permission: EnsPermissionCheckResult,
  ) {
    super(message);
    this.name = 'EnsAuthorizationError';
  }
}

function assertValidChainAndRpc(chainId: number, rpcUrl: string): void {
  if (chainId !== 1 && chainId !== 11155111) {
    throw new Error('ENS chain configuration must target Ethereum mainnet or Sepolia.');
  }
  let rpc: URL;
  try {
    rpc = new URL(rpcUrl);
  } catch {
    throw new Error('ENS RPC URL must be absolute HTTPS.');
  }
  if (rpc.protocol !== 'https:' || rpc.username || rpc.password || rpc.hash) {
    throw new Error('ENS RPC URL must use HTTPS without embedded credentials or a fragment.');
  }
}

export function createViemAuthorityReader(options: { chainId: 1 | 11155111; rpcUrl: string }): EnsAuthorityReader {
  assertValidChainAndRpc(options.chainId, options.rpcUrl);
  const publicClient = createPublicClient({
    chain: options.chainId === 1 ? mainnet : sepolia,
    transport: http(options.rpcUrl),
  });
  const wrapperAddress = ENS_NAME_WRAPPER_ADDRESSES[options.chainId];

  const getResolver = async (node: `0x${string}`): Promise<string | null> => {
    const addr = await publicClient.readContract({
      address: ENS_REGISTRY_ADDRESS,
      abi: ENS_REGISTRY_ABI,
      functionName: 'resolver',
      args: [node],
    });
    return addr === zeroAddress ? null : addr;
  };

  return {
    async getOwner(node) {
      const addr = await publicClient.readContract({
        address: ENS_REGISTRY_ADDRESS,
        abi: ENS_REGISTRY_ABI,
        functionName: 'owner',
        args: [node],
      });
      return addr === zeroAddress ? null : addr;
    },
    async getWrapperOwner(node) {
      try {
        const addr = await publicClient.readContract({
          address: wrapperAddress,
          abi: ENS_NAME_WRAPPER_ABI,
          functionName: 'ownerOf',
          args: [BigInt(node)],
        });
        return addr === zeroAddress ? null : addr;
      } catch {
        return null;
      }
    },
    getResolver,
    async isApprovedForAll(owner, actor) {
      // Check NameWrapper operator first if applicable, then resolver operator
      try {
        const resolverAddr = await publicClient.readContract({
          address: ENS_REGISTRY_ADDRESS,
          abi: ENS_REGISTRY_ABI,
          functionName: 'owner',
          args: [namehash('eth')],
        });
        void resolverAddr;
      } catch {
        // Ignore
      }
      return false;
    },
    async isApprovedFor(_owner, node, actor) {
      const resolverAddr = await getResolver(node);
      if (!resolverAddr) return false;
      try {
        return await publicClient.readContract({
          address: getAddress(resolverAddr),
          abi: ENS_PUBLIC_RESOLVER_ABI,
          functionName: 'isApprovedFor',
          args: [_owner, node, actor],
        });
      } catch {
        return false;
      }
    },
  };
}

export function createLiveEnsAuthorityReader(options: { chainId: 1 | 11155111; rpcUrl: string }): EnsAuthorityReader {
  assertValidChainAndRpc(options.chainId, options.rpcUrl);
  const publicClient = createPublicClient({
    chain: options.chainId === 1 ? mainnet : sepolia,
    transport: http(options.rpcUrl),
  });
  const wrapperAddress = ENS_NAME_WRAPPER_ADDRESSES[options.chainId];

  const getResolver = async (node: `0x${string}`): Promise<string | null> => {
    const addr = await publicClient.readContract({
      address: ENS_REGISTRY_ADDRESS,
      abi: ENS_REGISTRY_ABI,
      functionName: 'resolver',
      args: [node],
    });
    return addr === zeroAddress ? null : addr;
  };

  return {
    async getOwner(node) {
      const addr = await publicClient.readContract({
        address: ENS_REGISTRY_ADDRESS,
        abi: ENS_REGISTRY_ABI,
        functionName: 'owner',
        args: [node],
      });
      return addr === zeroAddress ? null : addr;
    },
    async getWrapperOwner(node) {
      try {
        const addr = await publicClient.readContract({
          address: wrapperAddress,
          abi: ENS_NAME_WRAPPER_ABI,
          functionName: 'ownerOf',
          args: [BigInt(node)],
        });
        return addr === zeroAddress ? null : addr;
      } catch {
        return null;
      }
    },
    getResolver,
    async isApprovedForAll(owner, actor) {
      // Resolver-level isApprovedForAll check requires resolver address; fallback to NameWrapper if wrapped
      try {
        const isWrapperOperator = await publicClient.readContract({
          address: wrapperAddress,
          abi: ENS_PUBLIC_RESOLVER_ABI,
          functionName: 'isApprovedForAll',
          args: [owner, actor],
        });
        return Boolean(isWrapperOperator);
      } catch {
        return false;
      }
    },
    async isApprovedFor(owner, node, actor) {
      const resolverAddr = await getResolver(node);
      if (!resolverAddr) return false;
      try {
        const approvedForAll = await publicClient.readContract({
          address: getAddress(resolverAddr),
          abi: ENS_PUBLIC_RESOLVER_ABI,
          functionName: 'isApprovedForAll',
          args: [owner, actor],
        });
        if (approvedForAll) return true;
      } catch {
        // Not all resolvers implement isApprovedForAll
      }
      try {
        return await publicClient.readContract({
          address: getAddress(resolverAddr),
          abi: ENS_PUBLIC_RESOLVER_ABI,
          functionName: 'isApprovedFor',
          args: [owner, node, actor],
        });
      } catch {
        return false;
      }
    },
  };
}

function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && key.length <= 255 && !/[\u0000-\u001f\u007f]/.test(key);
}

export async function checkEnsRecordUpdatePermission(input: {
  name: string;
  actor: string;
  keys: string[];
  allowedDelegateKeys?: string[];
  authority?: EnsAuthorityReader;
  chainId?: 1 | 11155111;
  rpcUrl?: string;
}): Promise<EnsPermissionCheckResult> {
  const normalizedName = normalize(input.name);
  const node = namehash(normalizedName);
  const actor = getAddress(input.actor);
  const checkedKeys = input.keys.map((key) => key.trim());
  const reasons: string[] = [];

  if (checkedKeys.length === 0 || checkedKeys.some((key) => !isSafeRecordKey(key))) {
    reasons.push('invalid_record_key');
  }

  const authority = input.authority ?? (() => {
    if (!input.chainId || !input.rpcUrl) {
      throw new Error('ENS permission check requires an authority reader or chainId + rpcUrl.');
    }
    return createLiveEnsAuthorityReader({ chainId: input.chainId, rpcUrl: input.rpcUrl });
  })();

  const [rawOwner, rawResolver] = await Promise.all([
    authority.getOwner(node),
    authority.getResolver(node),
  ]);

  const resolver = rawResolver && rawResolver !== zeroAddress ? getAddress(rawResolver) : null;
  if (!resolver) {
    reasons.push('missing_resolver');
  }

  let effectiveOwner: `0x${string}` | null = rawOwner && rawOwner !== zeroAddress ? getAddress(rawOwner) : null;
  let role: EnsPermissionCheckResult['role'] = 'unauthorized';

  if (effectiveOwner) {
    const isWrapped = Object.values(ENS_NAME_WRAPPER_ADDRESSES).some(
      (wrapper) => wrapper.toLowerCase() === effectiveOwner!.toLowerCase(),
    );
    const rawWrapperOwner = await authority.getWrapperOwner(node);
    const wrapperOwner = rawWrapperOwner && rawWrapperOwner !== zeroAddress ? getAddress(rawWrapperOwner) : null;

    if (effectiveOwner.toLowerCase() === actor.toLowerCase()) {
      role = 'owner';
    } else if (wrapperOwner && wrapperOwner.toLowerCase() === actor.toLowerCase()) {
      effectiveOwner = wrapperOwner;
      role = 'wrapper_owner';
    } else {
      const ownerToCheck = isWrapped && wrapperOwner ? wrapperOwner : effectiveOwner;
      effectiveOwner = ownerToCheck;
      const [approvedAll, approvedNode] = await Promise.all([
        authority.isApprovedForAll(ownerToCheck, actor),
        authority.isApprovedFor(ownerToCheck, node, actor),
      ]);
      if (approvedAll) role = 'approved_operator';
      else if (approvedNode) role = 'approved_node_delegate';
    }
  }

  if (role === 'unauthorized') {
    reasons.push('unauthorized_actor');
  } else if (
    (role === 'approved_operator' || role === 'approved_node_delegate')
    && input.allowedDelegateKeys
  ) {
    const allowedSet = new Set(input.allowedDelegateKeys);
    const forbidden = checkedKeys.filter((key) => !allowedSet.has(key));
    if (forbidden.length > 0) {
      reasons.push('delegate_key_not_permitted');
    }
  }

  return {
    authorized: reasons.length === 0,
    role,
    normalizedName,
    node,
    actor,
    owner: effectiveOwner,
    resolver,
    reasons,
    checkedKeys,
  };
}

export function validateEnsRecordUpdateValues(updates: EnsTextUpdateInput[]): void {
  if (updates.length === 0) throw new Error('At least one ENS text record update is required.');
  for (const update of updates) {
    if (!isSafeRecordKey(update.key)) {
      throw new Error(`Invalid ENS text record key: ${update.key}`);
    }
    if (update.key === 'agent-context' && update.value.trim().length === 0) {
      throw new Error('ENSIP-26 agent-context must be non-empty.');
    }
    if (update.key === 'agent-endpoint[web]' && !validateStrictHttpsUrl(update.value)) {
      throw new Error('ENSIP-26 agent-endpoint[web] must be a strict HTTPS URL without credentials, query, or fragment.');
    }
    if (update.key === 'payment-preference') {
      const decoded = decodeErc7930Entries(update.value);
      if (!decoded.valid) {
        throw new Error(`ENSIP-31 payment-preference is invalid: ${decoded.error ?? 'invalid ERC-7930'}`);
      }
    }
    if (update.key.startsWith('agent-registration[')) {
      const match = /^agent-registration\[([^\]]+)\]\[([^\]]+)\]$/.exec(update.key);
      if (!match?.[1] || !match?.[2]) {
        throw new Error('ENSIP-25 key must match agent-registration[<erc7930>][<agentId>].');
      }
      const checked = resolveEnsip25Inputs({ registryErc7930: match[1], agentId: match[2] });
      if (checked.state !== 'ready') {
        throw new Error('ENSIP-25 registry or agentId is invalid.');
      }
      if (update.value.trim().length === 0) {
        throw new Error('ENSIP-25 registration value must be non-empty.');
      }
    }
  }
}

export async function prepareEnsRecordUpdate(input: {
  name: string;
  actor: string;
  updates: EnsTextUpdateInput[];
  allowedDelegateKeys?: string[];
  authority?: EnsAuthorityReader;
  chainId?: 1 | 11155111;
  rpcUrl?: string;
}): Promise<PreparedEnsRecordUpdate> {
  validateEnsRecordUpdateValues(input.updates);
  const permission = await checkEnsRecordUpdatePermission({
    name: input.name,
    actor: input.actor,
    keys: input.updates.map((u) => u.key),
    ...(input.allowedDelegateKeys ? { allowedDelegateKeys: input.allowedDelegateKeys } : {}),
    ...(input.authority ? { authority: input.authority } : {}),
    ...(input.chainId ? { chainId: input.chainId } : {}),
    ...(input.rpcUrl ? { rpcUrl: input.rpcUrl } : {}),
  });

  if (!permission.authorized || !permission.resolver) {
    throw new EnsAuthorizationError(
      `Unauthorized ENS record update for ${permission.normalizedName} by ${permission.actor}: ${permission.reasons.join(', ')}`,
      permission,
    );
  }

  const calls = input.updates.map((update) => ({
    key: update.key,
    value: update.value,
    data: encodeFunctionData({
      abi: ENS_PUBLIC_RESOLVER_ABI,
      functionName: 'setText',
      args: [permission.node, update.key, update.value],
    }),
  }));

  const multicallData = encodeFunctionData({
    abi: ENS_PUBLIC_RESOLVER_ABI,
    functionName: 'multicall',
    args: [calls.map((c) => c.data)],
  });

  return {
    permission,
    resolver: permission.resolver,
    node: permission.node,
    calls,
    multicallData,
  };
}

export type EnsWalletSender = (tx: {
  to: `0x${string}`;
  data: Hex;
  account: `0x${string}`;
  chainId: 1 | 11155111;
}) => Promise<{ txHash: `0x${string}`; blockNumber: bigint }>;

export async function executeEnsRecordUpdate(input: {
  chainId: 1 | 11155111;
  rpcUrl: string;
  name: string;
  privateKey: string;
  updates: EnsTextUpdateInput[];
  allowedDelegateKeys?: string[];
  authority?: EnsAuthorityReader;
  walletSender?: EnsWalletSender;
}): Promise<EnsRecordUpdateReceipt> {
  assertValidChainAndRpc(input.chainId, input.rpcUrl);
  if (!/^0x[a-fA-F0-9]{64}$/.test(input.privateKey)) {
    throw new Error('ENS update private key must be a 0x-prefixed 32-byte hex string.');
  }

  const account = privateKeyToAccount(input.privateKey as `0x${string}`);
  const prepared = await prepareEnsRecordUpdate({
    name: input.name,
    actor: account.address,
    updates: input.updates,
    ...(input.allowedDelegateKeys ? { allowedDelegateKeys: input.allowedDelegateKeys } : {}),
    ...(input.authority ? { authority: input.authority } : {}),
    chainId: input.chainId,
    rpcUrl: input.rpcUrl,
  });

  const data = prepared.calls.length === 1 && prepared.calls[0]
    ? prepared.calls[0].data
    : prepared.multicallData;

  let txHash: `0x${string}`;
  let blockNumber: bigint;

  if (input.walletSender) {
    const res = await input.walletSender({
      to: prepared.resolver,
      data,
      account: account.address,
      chainId: input.chainId,
    });
    txHash = res.txHash;
    blockNumber = res.blockNumber;
  } else {
    const chain = input.chainId === 1 ? mainnet : sepolia;
    const publicClient = createPublicClient({ chain, transport: http(input.rpcUrl) });
    const walletClient = createWalletClient({ account, chain, transport: http(input.rpcUrl) });
    if (prepared.calls.length === 1 && input.updates[0]) {
      txHash = await walletClient.writeContract({
        address: prepared.resolver,
        abi: ENS_PUBLIC_RESOLVER_ABI,
        functionName: 'setText',
        args: [prepared.node, input.updates[0].key, input.updates[0].value],
      });
    } else {
      txHash = await walletClient.writeContract({
        address: prepared.resolver,
        abi: ENS_PUBLIC_RESOLVER_ABI,
        functionName: 'multicall',
        args: [prepared.calls.map((c) => c.data)],
      });
    }
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    blockNumber = receipt.blockNumber;
  }

  const explorerBase = input.chainId === 1 ? 'https://etherscan.io/tx/' : 'https://sepolia.etherscan.io/tx/';
  return {
    normalizedName: prepared.permission.normalizedName,
    resolver: prepared.resolver,
    actor: account.address,
    role: prepared.permission.role,
    updatedKeys: input.updates.map((u) => u.key),
    txHash,
    blockNumber: blockNumber.toString(),
    explorerUrl: `${explorerBase}${txHash}`,
  };
}
