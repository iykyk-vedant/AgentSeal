import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  namehash,
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from 'viem';
import {
  decodeErc7930Entries,
  encodeErc7930EvmAddress,
  type DecodedErc7930Entry,
} from './erc7930.js';

export interface Ensip25RegistryInput {
  erc7930?: string;
  chainId?: number;
  address?: string;
  agentId: string;
}

export interface Ensip25Verification {
  evaluated: boolean;
  verified: boolean;
  key: string | null;
  registryErc7930: string | null;
  registryChainId: number | null;
  registryAddress: string | null;
  agentId: string | null;
  value: string | null;
}

export interface Ensip26Verification {
  verified: boolean;
  context: string | null;
  parsedContext: Record<string, unknown> | null;
  webEndpoint: string | null;
  legacyEndpoint: string | null;
}

export interface Ensip28Verification {
  verified: boolean;
  accountListed: boolean;
  proofType: 'eip712' | 'eip1271' | null;
  expiresAt: string | null;
  signerAddress: string | null;
}

export interface Ensip31Verification {
  verified: boolean;
  entries: DecodedErc7930Entry[];
}

export type VerifyMessageFn = (params: {
  address: `0x${string}`;
  domain: { name: 'ENS Name Owned Accounts'; version: '1'; chainId: number };
  message: { node: `0x${string}`; accountChainId: bigint; account: `0x${string}`; expiresAt: bigint };
  signature: `0x${string}`;
}) => Promise<boolean>;

export const ENSIP28_TYPES = {
  Consent: [
    { name: 'node', type: 'bytes32' },
    { name: 'accountChainId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'expiresAt', type: 'uint256' },
  ],
} as const;

function ensip28Domain(chainId: number) {
  return { name: 'ENS Name Owned Accounts' as const, version: '1' as const, chainId };
}

function parseExpiry(expiresAt?: string): bigint {
  const ms = expiresAt ? Date.parse(expiresAt) : Date.now() + 365 * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(ms)) throw new Error('ENSIP-28 expiry must be a valid timestamp.');
  return BigInt(Math.floor(ms / 1000));
}

export function validateStrictHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol === 'https:'
      && !parsed.username
      && !parsed.password
      && !parsed.search
      && !parsed.hash
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveEnsip25Inputs(input: {
  registryErc7930?: string | undefined;
  registryChainId?: number | undefined;
  registryAddress?: string | undefined;
  agentId?: string | undefined;
}):
  | { state: 'missing' }
  | { state: 'invalid'; reason: string }
  | {
    state: 'ready';
    key: string;
    registryErc7930: string;
    registryChainId: number | null;
    registryAddress: string | null;
    agentId: string;
  } {
  const hasAny = Boolean(
    input.registryErc7930
    || input.registryChainId !== undefined
    || input.registryAddress
    || input.agentId,
  );
  if (!hasAny) return { state: 'missing' };

  const agentId = input.agentId?.trim() ?? '';
  if (!agentId || agentId.length > 128 || agentId.includes('[') || agentId.includes(']')) {
    return { state: 'invalid', reason: 'ENSIP-25 agentId must be a non-empty string without brackets.' };
  }

  let registryErc7930: string;
  if (input.registryErc7930) {
    registryErc7930 = input.registryErc7930.trim().toLowerCase();
  } else if (input.registryChainId !== undefined && input.registryAddress) {
    try {
      registryErc7930 = encodeErc7930EvmAddress({
        chainId: input.registryChainId,
        address: input.registryAddress,
      });
    } catch {
      return { state: 'invalid', reason: 'ENSIP-25 registry chainId or contract address is invalid.' };
    }
  } else {
    return { state: 'invalid', reason: 'ENSIP-25 requires both registry ERC-7930 (or chainId + address) and agentId.' };
  }

  const decoded = decodeErc7930Entries(registryErc7930);
  if (!decoded.valid || decoded.entries.length !== 1 || !decoded.entries[0]?.address) {
    return { state: 'invalid', reason: 'ENSIP-25 registry must decode to a single ERC-7930 v1 contract address.' };
  }
  const entry = decoded.entries[0];
  const canonicalHex = entry.rawHex.toLowerCase();
  return {
    state: 'ready',
    key: `agent-registration[${canonicalHex}][${agentId}]`,
    registryErc7930: canonicalHex,
    registryChainId: entry.chainId,
    registryAddress: entry.address,
    agentId,
  };
}

export function formatEnsip28ConsentMessage(params: {
  name: string;
  chainId: number;
  address: string;
  expiresAt?: string;
  statement?: string;
}): string {
  const checksummed = getAddress(params.address);
  const lines = [
    'ENSIP-28 Account Association',
    `Name: ${params.name.trim().toLowerCase()}`,
    `Chain ID: ${params.chainId}`,
    `Account: ${checksummed}`,
  ];
  if (params.expiresAt) lines.push(`Expires At: ${params.expiresAt}`);
  if (params.statement) lines.push(`Statement: ${params.statement}`);
  return lines.join('\n');
}

export async function createEnsip28ConsentProof(params: {
  name: string;
  chainId: number;
  account: {
    address: Address;
    signTypedData: (args: {
      domain: ReturnType<typeof ensip28Domain>;
      types: typeof ENSIP28_TYPES;
      primaryType: 'Consent';
      message: { node: Hex; accountChainId: bigint; account: Address; expiresAt: bigint };
    }) => Promise<Hex>;
  };
  expiresAt?: string;
}): Promise<string> {
  const expiresAt = parseExpiry(params.expiresAt);
  const message = {
    node: namehash(params.name.trim().toLowerCase()),
    accountChainId: BigInt(params.chainId),
    account: getAddress(params.account.address),
    expiresAt,
  };
  const signature = await params.account.signTypedData({
    domain: ensip28Domain(params.chainId),
    types: ENSIP28_TYPES,
    primaryType: 'Consent',
    message,
  });
  return encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [expiresAt, signature]);
}

export function parseEnsip28AccountList(value: string | null | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (!/^0x(?:[0-9a-fA-F]{64})+$/.test(trimmed)) return [];
  const words = trimmed.slice(2).match(/.{64}/g) ?? [];
  return words.flatMap((word) => {
    if (!/^0{24}[0-9a-fA-F]{40}$/.test(word)) return [];
    return [`0x${word.slice(24).toLowerCase()}`];
  });
}

export async function verifyEnsip28Association(params: {
  normalizedName: string;
  chainId: number;
  expectedAddress: string;
  accountListValue: string | null;
  accountProofValue: string | null;
  verifyMessageFn?: VerifyMessageFn;
  now?: Date;
}): Promise<{ verification: Ensip28Verification; reason: string | null }> {
  const expectedLower = params.expectedAddress.toLowerCase();
  const listedAccounts = parseEnsip28AccountList(params.accountListValue);
  const accountListed = listedAccounts.includes(expectedLower);

  if (!params.accountListValue || !params.accountProofValue) {
    return {
      verification: {
        verified: false,
        accountListed,
        proofType: null,
        expiresAt: null,
        signerAddress: null,
      },
      reason: 'missing_account_association_proof',
    };
  }

  if (!accountListed) {
    return {
      verification: {
        verified: false,
        accountListed: false,
        proofType: null,
        expiresAt: null,
        signerAddress: null,
      },
      reason: 'invalid_account_association_proof',
    };
  }

  let signature: `0x${string}`;
  let expiresAt: bigint;
  const trimmedProof = params.accountProofValue.trim();
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(trimmedProof)) {
    return {
      verification: { verified: false, accountListed: true, proofType: null, expiresAt: null, signerAddress: null },
      reason: 'invalid_account_association_proof',
    };
  }
  try {
    [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], trimmedProof as Hex);
  } catch {
    return {
      verification: { verified: false, accountListed: true, proofType: null, expiresAt: null, signerAddress: null },
      reason: 'invalid_account_association_proof',
    };
  }
  const expirySeconds = expiresAt;
  const nowSeconds = BigInt(Math.floor((params.now ?? new Date()).getTime() / 1000));
  const expiresAtIso = new Date(Number(expirySeconds) * 1000).toISOString();
  if (
    expirySeconds === 0n
    || signature === '0x'
    || expirySeconds <= nowSeconds
    || expirySeconds > nowSeconds + 2n * 365n * 24n * 60n * 60n
  ) {
      return {
        verification: { verified: false, accountListed: true, proofType: null, expiresAt: expiresAtIso, signerAddress: null },
        reason: 'expired_account_association_proof',
      };
  }

  const checksummed = getAddress(params.expectedAddress);
  const domain = ensip28Domain(params.chainId);
  const message = {
    node: namehash(params.normalizedName),
    accountChainId: BigInt(params.chainId),
    account: checksummed,
    expiresAt: expirySeconds,
  };
  let recovered: string | null = null;
  try {
    recovered = await recoverTypedDataAddress({ domain, types: ENSIP28_TYPES, primaryType: 'Consent', message, signature });
  } catch {
    recovered = null;
  }
  if (recovered?.toLowerCase() === checksummed.toLowerCase()) {
      return {
        verification: {
          verified: true,
          accountListed: true,
          proofType: 'eip712',
          expiresAt: expiresAtIso,
          signerAddress: checksummed,
        },
        reason: null,
      };
  }
  if (params.verifyMessageFn) {
    try {
      const contractOk = await params.verifyMessageFn({ address: checksummed, domain, message, signature });
      if (contractOk) {
        return {
          verification: {
            verified: true,
            accountListed: true,
            proofType: 'eip1271',
          expiresAt: expiresAtIso,
            signerAddress: checksummed,
          },
          reason: null,
        };
      }
    } catch {
      // A contract account that reverts is not associated.
    }
  }

  return {
    verification: { verified: false, accountListed: true, proofType: null, expiresAt: expiresAtIso, signerAddress: null },
    reason: 'invalid_account_association_proof',
  };
}
