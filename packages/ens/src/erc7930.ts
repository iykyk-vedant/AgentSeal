import { getAddress } from 'viem';

const CHAIN_NAMES: Record<number, string> = {
  1: 'Ethereum',
  10: 'OP Mainnet',
  137: 'Polygon',
  295: 'Hedera Mainnet',
  296: 'Hedera Testnet',
  8453: 'Base',
  42161: 'Arbitrum One',
  42220: 'Celo',
  84532: 'Base Sepolia',
  11155111: 'Sepolia',
};

const CHAIN_TYPES: Record<string, string> = {
  '0000': 'eip155',
  '0001': 'bip122',
  '0002': 'solana',
};

export interface DecodedErc7930Entry {
  version: number;
  chainType: string;
  chainTypeHex: string;
  chainReferenceHex: string;
  chainId: number | null;
  chainName: string | null;
  address: string | null;
  kind: 'native_chain' | 'token_or_account';
  rawHex: string;
}

export interface PaymentPreferenceDecodeResult {
  valid: boolean;
  entries: DecodedErc7930Entry[];
  error?: string;
}

export function getEvmChainName(chainId: number | null): string | null {
  if (chainId === null) return null;
  return CHAIN_NAMES[chainId] ?? `eip155:${chainId}`;
}

function decodeUnsignedBigIntHex(hex: string): bigint {
  return hex.length === 0 ? 0n : BigInt(`0x${hex}`);
}

export function decodeErc7930Entries(value: string | null | undefined): PaymentPreferenceDecodeResult {
  if (!value || !/^0x(?:[0-9a-fA-F]{2})+$/.test(value)) {
    return { valid: false, entries: [], error: value ? 'ERC-7930 payload must be an even-length 0x-prefixed hex string.' : 'Missing ERC-7930 payload.' };
  }
  const bytes = value.slice(2).toLowerCase();
  const entries: DecodedErc7930Entry[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    const startOffset = offset;
    if (bytes.length - offset < 12) {
      return { valid: false, entries: [], error: 'Truncated ERC-7930 entry header.' };
    }
    const versionHex = bytes.slice(offset, offset + 4);
    const version = Number.parseInt(versionHex, 16);
    if (version !== 1) {
      return { valid: false, entries: [], error: `Unsupported ERC-7930 version 0x${versionHex}.` };
    }
    offset += 4;

    const chainTypeRaw = bytes.slice(offset, offset + 4);
    const chainType = CHAIN_TYPES[chainTypeRaw] ?? `0x${chainTypeRaw}`;
    offset += 4;

    const chainReferenceLength = Number.parseInt(bytes.slice(offset, offset + 2), 16);
    offset += 2;
    const chainReferenceHexLength = chainReferenceLength * 2;
    if (bytes.length - offset < chainReferenceHexLength + 2) {
      return { valid: false, entries: [], error: 'Truncated ERC-7930 chain reference.' };
    }
    const chainReferenceBody = bytes.slice(offset, offset + chainReferenceHexLength);
    offset += chainReferenceHexLength;

    const addressLength = Number.parseInt(bytes.slice(offset, offset + 2), 16);
    offset += 2;
    const addressHexLength = addressLength * 2;
    if (chainReferenceLength === 0 && addressLength === 0) {
      return { valid: false, entries: [], error: 'ERC-7930 entry cannot omit both chain reference and address.' };
    }
    if (bytes.length - offset < addressHexLength) {
      return { valid: false, entries: [], error: 'Truncated ERC-7930 address.' };
    }
    const addressBody = bytes.slice(offset, offset + addressHexLength);
    offset += addressHexLength;

    let chainId: number | null = null;
    if (chainType === 'eip155' && chainReferenceLength > 0) {
      const parsed = decodeUnsignedBigIntHex(chainReferenceBody);
      if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
        return { valid: false, entries: [], error: 'ERC-7930 eip155 chain ID exceeds safe integer bounds.' };
      }
      chainId = Number(parsed);
      if (chainId <= 0) {
        return { valid: false, entries: [], error: 'ERC-7930 eip155 chain ID must be positive.' };
      }
    }

    let address: string | null = null;
    if (addressLength > 0) {
      if (chainType === 'eip155') {
        if (addressLength !== 20) {
          return { valid: false, entries: [], error: 'ERC-7930 eip155 addresses must be 20 bytes.' };
        }
        address = getAddress(`0x${addressBody}`);
      } else {
        address = `0x${addressBody}`;
      }
    }

    entries.push({
      version,
      chainType,
      chainTypeHex: `0x${chainTypeRaw}`,
      chainReferenceHex: chainReferenceLength > 0 ? `0x${chainReferenceBody}` : '0x',
      chainId,
      chainName: getEvmChainName(chainId),
      address,
      kind: addressLength === 0 ? 'native_chain' : 'token_or_account',
      rawHex: `0x${bytes.slice(startOffset, offset)}`,
    });
  }

  return entries.length > 0
    ? { valid: true, entries }
    : { valid: false, entries: [], error: 'ERC-7930 payload contained zero entries.' };
}

export const decodePaymentPreference = decodeErc7930Entries;

export function encodeErc7930EvmAddress(input: { chainId: number; address?: string | null }): string {
  if (!Number.isSafeInteger(input.chainId) || input.chainId <= 0) {
    throw new Error('ERC-7930 EVM chainId must be a positive safe integer.');
  }
  let chainHex = input.chainId.toString(16);
  if (chainHex.length % 2 === 1) chainHex = `0${chainHex}`;
  const chainRefLen = (chainHex.length / 2).toString(16).padStart(2, '0');

  if (!input.address) {
    return `0x00010000${chainRefLen}${chainHex}00`;
  }
  const checksummed = getAddress(input.address);
  const addressBody = checksummed.slice(2).toLowerCase();
  return `0x00010000${chainRefLen}${chainHex}14${addressBody}`;
}
