import { getAddress, verifyMessage } from 'viem';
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
  proofType: 'eip191' | 'eip1271' | null;
  expiresAt: string | null;
  signerAddress: string | null;
}

export interface Ensip31Verification {
  verified: boolean;
  entries: DecodedErc7930Entry[];
}

export type VerifyMessageFn = (params: {
  address: `0x${string}`;
  message: string;
  signature: `0x${string}`;
}) => Promise<boolean>;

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
  account: { address: `0x${string}`; signMessage: (args: { message: string }) => Promise<`0x${string}`> };
  expiresAt?: string;
  statement?: string;
}): Promise<string> {
  const message = formatEnsip28ConsentMessage({
    name: params.name,
    chainId: params.chainId,
    address: params.account.address,
    ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
    ...(params.statement ? { statement: params.statement } : {}),
  });
  const signature = await params.account.signMessage({ message });
  return JSON.stringify({
    message,
    signature,
    ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
  });
}

export function parseEnsip28AccountList(value: string | null | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item): item is string => typeof item === 'string' && /^0x[a-fA-F0-9]{40}$/.test(item.trim()))
        .map((item) => item.trim().toLowerCase());
    } catch {
      return [];
    }
  }
  return trimmed
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter((item) => /^0x[a-fA-F0-9]{40}$/.test(item))
    .map((item) => item.toLowerCase());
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

  let message: string;
  let signature: `0x${string}`;
  let expiresAt: string | null = null;
  const trimmedProof = params.accountProofValue.trim();

  if (trimmedProof.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmedProof) as { message?: unknown; signature?: unknown; expiresAt?: unknown };
      if (typeof parsed.message !== 'string' || typeof parsed.signature !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(parsed.signature)) {
        return {
          verification: { verified: false, accountListed: true, proofType: null, expiresAt: null, signerAddress: null },
          reason: 'invalid_account_association_proof',
        };
      }
      message = parsed.message;
      signature = parsed.signature as `0x${string}`;
      if (typeof parsed.expiresAt === 'string') expiresAt = parsed.expiresAt;
    } catch {
      return {
        verification: { verified: false, accountListed: true, proofType: null, expiresAt: null, signerAddress: null },
        reason: 'invalid_account_association_proof',
      };
    }
  } else if (/^0x(?:[0-9a-fA-F]{2})+$/.test(trimmedProof)) {
    message = formatEnsip28ConsentMessage({
      name: params.normalizedName,
      chainId: params.chainId,
      address: params.expectedAddress,
    });
    signature = trimmedProof as `0x${string}`;
  } else {
    return {
      verification: { verified: false, accountListed: true, proofType: null, expiresAt: null, signerAddress: null },
      reason: 'invalid_account_association_proof',
    };
  }

  const lowerMessage = message.toLowerCase();
  if (
    !lowerMessage.includes(params.normalizedName.toLowerCase())
    || !lowerMessage.includes(expectedLower)
    || !lowerMessage.includes(String(params.chainId))
  ) {
    return {
      verification: { verified: false, accountListed: true, proofType: null, expiresAt, signerAddress: null },
      reason: 'invalid_account_association_proof',
    };
  }

  const expiresMatch = /^Expires At:\s*(.+)$/im.exec(message);
  if (!expiresAt && expiresMatch?.[1]) {
    expiresAt = expiresMatch[1].trim();
  }
  if (expiresAt) {
    const expiryMs = Date.parse(expiresAt);
    const nowMs = (params.now ?? new Date()).getTime();
    if (!Number.isFinite(expiryMs) || expiryMs <= nowMs) {
      return {
        verification: { verified: false, accountListed: true, proofType: null, expiresAt, signerAddress: null },
        reason: 'expired_account_association_proof',
      };
    }
  }

  const checksummed = getAddress(params.expectedAddress);
  try {
    let eip191Ok = false;
    try {
      eip191Ok = await verifyMessage({ address: checksummed, message, signature });
    } catch {
      eip191Ok = false;
    }
    if (eip191Ok) {
      return {
        verification: {
          verified: true,
          accountListed: true,
          proofType: 'eip191',
          expiresAt,
          signerAddress: checksummed,
        },
        reason: null,
      };
    }
    if (params.verifyMessageFn) {
      const contractOk = await params.verifyMessageFn({ address: checksummed, message, signature });
      if (contractOk) {
        return {
          verification: {
            verified: true,
            accountListed: true,
            proofType: 'eip1271',
            expiresAt,
            signerAddress: checksummed,
          },
          reason: null,
        };
      }
    }
  } catch {
    // Fall through to invalid proof failure
  }

  return {
    verification: { verified: false, accountListed: true, proofType: null, expiresAt, signerAddress: null },
    reason: 'invalid_account_association_proof',
  };
}
