import { createPublicClient, http } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import {
  decodeErc7930Entries,
  decodePaymentPreference,
  encodeErc7930EvmAddress,
  getEvmChainName,
  type DecodedErc7930Entry,
  type PaymentPreferenceDecodeResult,
} from './erc7930.js';
import {
  createEnsip28ConsentProof,
  ENSIP28_TYPES,
  formatEnsip28ConsentMessage,
  parseEnsip28AccountList,
  resolveEnsip25Inputs,
  validateStrictHttpsUrl,
  verifyEnsip28Association,
  type Ensip25RegistryInput,
  type Ensip25Verification,
  type Ensip26Verification,
  type Ensip28Verification,
  type Ensip31Verification,
  type VerifyMessageFn,
} from './ensip.js';
import {
  checkEnsRecordUpdatePermission,
  createLiveEnsAuthorityReader,
  ENS_NAME_WRAPPER_ADDRESSES,
  ENS_REGISTRY_ADDRESS,
  EnsAuthorizationError,
  executeEnsRecordUpdate,
  prepareEnsRecordUpdate,
  validateEnsRecordUpdateValues,
  type EnsAuthorityReader,
  type EnsPermissionCheckResult,
  type EnsRecordUpdateReceipt,
  type EnsTextUpdateInput,
  type EnsWalletSender,
  type PreparedEnsRecordUpdate,
} from './update.js';

export {
  checkEnsRecordUpdatePermission,
  createEnsip28ConsentProof,
  createLiveEnsAuthorityReader,
  decodeErc7930Entries,
  decodePaymentPreference,
  encodeErc7930EvmAddress,
  ENS_NAME_WRAPPER_ADDRESSES,
  ENS_REGISTRY_ADDRESS,
  EnsAuthorizationError,
  executeEnsRecordUpdate,
  formatEnsip28ConsentMessage,
  getEvmChainName,
  parseEnsip28AccountList,
  prepareEnsRecordUpdate,
  resolveEnsip25Inputs,
  validateEnsRecordUpdateValues,
  validateStrictHttpsUrl,
  verifyEnsip28Association,
};
export type {
  DecodedErc7930Entry,
  EnsAuthorityReader,
  Ensip25RegistryInput,
  Ensip25Verification,
  Ensip26Verification,
  Ensip28Verification,
  Ensip31Verification,
  EnsPermissionCheckResult,
  EnsRecordUpdateReceipt,
  EnsTextUpdateInput,
  EnsWalletSender,
  PaymentPreferenceDecodeResult,
  PreparedEnsRecordUpdate,
  VerifyMessageFn,
};

export interface EnsRecordClient {
  normalize(name: string): string;
  resolveAddress(name: string, coinType?: bigint): Promise<string | null>;
  resolveText(name: string, key: string): Promise<string | null>;
  verifyMessage?: VerifyMessageFn;
}

export interface EnsLookupOptions {
  registryErc7930?: string;
  registryChainId?: number;
  registryAddress?: string;
  agentId?: string;
  expectedAddress?: string;
  actor?: string;
  updateKeys?: string[];
  allowedDelegateKeys?: string[];
}

export interface EnsLookup {
  verified: boolean;
  normalizedName: string;
  address: string | null;
  endpoint: string | null;
  payment: { chain: string; asset: string } | null;
  paymentPreferences: DecodedErc7930Entry[];
  paymentReceivers: Record<string, string>;
  ensip25: Ensip25Verification;
  ensip26: Ensip26Verification;
  ensip28: Ensip28Verification;
  ensip31: Ensip31Verification;
  permissions?: EnsPermissionCheckResult;
  records: { key: string; value: string | null; standard: string }[];
  reasons: string[];
  resolvedAt: string;
}

export function createEnsObserverResolver(options: {
  chainId: number;
  rpcUrl: string;
  expectedAddress: string;
  registry?: Partial<Ensip25RegistryInput>;
  authority?: EnsAuthorityReader;
  client?: EnsRecordClient;
}) {
  if (options.chainId !== 1 && options.chainId !== 11155111) {
    throw new Error('ENS chain configuration must target Ethereum mainnet or Sepolia.');
  }
  let rpc: URL;
  try {
    rpc = new URL(options.rpcUrl);
  } catch {
    throw new Error('ENS RPC URL must be absolute HTTPS.');
  }
  if (rpc.protocol !== 'https:' || rpc.username || rpc.password || rpc.hash) {
    throw new Error('ENS RPC URL must use HTTPS without embedded credentials or a fragment.');
  }
  if (!/^0x[a-fA-F0-9]{40}$/.test(options.expectedAddress)) {
    throw new Error('Expected observer address is invalid.');
  }

  const client: EnsRecordClient = options.client ?? (() => {
    const publicClient = createPublicClient({
      chain: options.chainId === 1 ? mainnet : sepolia,
      transport: http(options.rpcUrl),
    });
    return {
      normalize,
      async resolveAddress(name, coinType) {
        return await publicClient.getEnsAddress({ name: normalize(name), ...(coinType !== undefined ? { coinType } : {}), strict: true }) ?? null;
      },
      async resolveText(name, key) {
        return await publicClient.getEnsText({ name: normalize(name), key, strict: true }) ?? null;
      },
      async verifyMessage({ address, domain, message, signature }) {
        return await publicClient.verifyTypedData({ address, domain, types: ENSIP28_TYPES, primaryType: 'Consent', message, signature });
      },
    };
  })();

  const authorityReader = options.authority ?? (options.client ? undefined : createLiveEnsAuthorityReader({
    chainId: options.chainId as 1 | 11155111,
    rpcUrl: options.rpcUrl,
  }));

  return {
    async checkUpdatePermission(input: {
      name: string;
      actor: string;
      keys: string[];
      allowedDelegateKeys?: string[];
    }): Promise<EnsPermissionCheckResult> {
      return checkEnsRecordUpdatePermission({
        name: input.name,
        actor: input.actor,
        keys: input.keys,
        ...(input.allowedDelegateKeys ? { allowedDelegateKeys: input.allowedDelegateKeys } : {}),
        ...(authorityReader ? { authority: authorityReader } : {}),
        chainId: options.chainId as 1 | 11155111,
        rpcUrl: options.rpcUrl,
      });
    },

    async lookup(inputName: string, lookupOptions?: EnsLookupOptions): Promise<EnsLookup> {
      let normalizedName: string;
      try {
        normalizedName = client.normalize(inputName);
      } catch {
        return {
          verified: false,
          normalizedName: '',
          address: null,
          endpoint: null,
          payment: null,
          paymentPreferences: [],
          paymentReceivers: {},
          ensip25: { evaluated: false, verified: false, key: null, registryErc7930: null, registryChainId: null, registryAddress: null, agentId: null, value: null },
          ensip26: { verified: false, context: null, parsedContext: null, webEndpoint: null, legacyEndpoint: null },
          ensip28: { verified: false, accountListed: false, proofType: null, expiresAt: null, signerAddress: null },
          ensip31: { verified: false, entries: [] },
          records: [],
          reasons: ['invalid_name'],
          resolvedAt: new Date().toISOString(),
        };
      }

      const targetExpected = lookupOptions?.expectedAddress ?? options.expectedAddress;
      const expectedLower = targetExpected.toLowerCase();
      const accountListKey = `accounts[${options.chainId}]`;
      const accountProofKey = `accounts[${options.chainId}][${expectedLower}]`;

      const ensip25Resolution = resolveEnsip25Inputs({
        ...(lookupOptions?.registryErc7930 ?? options.registry?.erc7930
          ? { registryErc7930: lookupOptions?.registryErc7930 ?? options.registry?.erc7930 }
          : {}),
        ...(lookupOptions?.registryChainId ?? options.registry?.chainId
          ? { registryChainId: lookupOptions?.registryChainId ?? options.registry?.chainId }
          : {}),
        ...(lookupOptions?.registryAddress ?? options.registry?.address
          ? { registryAddress: lookupOptions?.registryAddress ?? options.registry?.address }
          : {}),
        ...(lookupOptions?.agentId ?? options.registry?.agentId
          ? { agentId: lookupOptions?.agentId ?? options.registry?.agentId }
          : {}),
      });

      const baseKeys = [
        ['agent-context', 'ENSIP-26'],
        ['agent-endpoint[web]', 'ENSIP-26'],
        ['payment-preference', 'ENSIP-31'],
        [accountListKey, 'ENSIP-28'],
        [accountProofKey, 'ENSIP-28'],
        ['com.agentseal.endpoint', 'AgentSeal legacy'],
        ['com.agentseal.payment.chain', 'AgentSeal legacy'],
        ['com.agentseal.payment.asset', 'AgentSeal legacy'],
      ] as const;

      const resolvedKeys: Array<readonly [string, string]> = [...baseKeys];
      if (ensip25Resolution.state === 'ready') {
        resolvedKeys.push([ensip25Resolution.key, 'ENSIP-25']);
      }

      const [address, ...values] = await Promise.all([
        client.resolveAddress(normalizedName),
        ...resolvedKeys.map(([key]) => client.resolveText(normalizedName, key)),
      ]);

      const recordValues = new Map(resolvedKeys.map(([key], index) => [key, values[index] ?? null]));
      const agentContext = recordValues.get('agent-context') ?? null;
      const standardEndpointValue = recordValues.get('agent-endpoint[web]') ?? null;
      const standardPaymentPreference = recordValues.get('payment-preference') ?? null;
      const accountListValue = recordValues.get(accountListKey) ?? null;
      const accountProofValue = recordValues.get(accountProofKey) ?? null;
      const legacyEndpointValue = recordValues.get('com.agentseal.endpoint') ?? null;
      const paymentChain = recordValues.get('com.agentseal.payment.chain') ?? null;
      const paymentAsset = recordValues.get('com.agentseal.payment.asset') ?? null;

      const records: { key: string; value: string | null; standard: string }[] = [
        { key: 'addr (coinType 60)', value: address, standard: 'ENSIP-9' },
        ...baseKeys.map(([key, standard]) => ({ key, value: recordValues.get(key) ?? null, standard })),
      ];

      const reasons: string[] = [];
      if (!address || address.toLowerCase() !== expectedLower) {
        reasons.push('address_mismatch');
      }

      // ENSIP-26
      let parsedContext: Record<string, unknown> | null = null;
      if (agentContext && agentContext.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(agentContext) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedContext = parsed as Record<string, unknown>;
          }
        } catch {
          parsedContext = null;
        }
      }
      if (!agentContext || agentContext.trim().length === 0) {
        reasons.push('missing_agent_context');
      }
      const webEndpoint = validateStrictHttpsUrl(standardEndpointValue);
      const legacyEndpoint = validateStrictHttpsUrl(legacyEndpointValue);
      const endpoint = webEndpoint ?? legacyEndpoint;
      if (!webEndpoint) {
        reasons.push('missing_agent_endpoint_web');
      }
      const ensip26: Ensip26Verification = {
        verified: Boolean(agentContext && agentContext.trim().length > 0 && webEndpoint),
        context: agentContext,
        parsedContext,
        webEndpoint,
        legacyEndpoint,
      };

      // ENSIP-31
      const decodedPayment = decodeErc7930Entries(standardPaymentPreference);
      if (!decodedPayment.valid) {
        reasons.push(standardPaymentPreference ? 'invalid_payment_preference_record' : 'missing_payment_preference');
      }
      const chainAllowed = paymentChain === 'hedera-mainnet' || paymentChain === 'hedera-testnet';
      const assetAllowed = paymentAsset === 'HBAR' || /^0\.0\.\d+$/.test(paymentAsset ?? '');
      const firstPref = decodedPayment.entries[0];
      const payment = decodedPayment.valid && firstPref
        ? {
          chain: `${firstPref.chainName ?? firstPref.chainType}${firstPref.chainId ? ` (eip155:${firstPref.chainId})` : ''}`,
          asset: firstPref.address ?? 'native',
        }
        : chainAllowed && assetAllowed
          ? { chain: paymentChain!, asset: paymentAsset! }
          : null;
      if (!payment && !reasons.includes('missing_payment_preference') && !reasons.includes('invalid_payment_preference_record')) {
        reasons.push('invalid_payment_preference');
      }
      const ensip31: Ensip31Verification = {
        verified: decodedPayment.valid,
        entries: decodedPayment.entries,
      };
      const receiverEntries = decodedPayment.entries.filter((entry) => entry.chainType === 'eip155' && entry.chainId !== null && entry.chainId <= 0x7fffffff);
      const paymentReceiverValues = await Promise.all(receiverEntries.map(async (entry) => {
        const coinType = entry.chainId === 1 ? 60n : 0x80000000n | BigInt(entry.chainId!);
        const receiver = await client.resolveAddress(normalizedName, coinType);
        return receiver && /^0x[a-fA-F0-9]{40}$/.test(receiver) ? [String(entry.chainId), receiver] as const : null;
      }));
      const paymentReceivers = Object.fromEntries(paymentReceiverValues.filter((item): item is readonly [string, string] => item !== null));

      // ENSIP-28
      const ensip28Result = await verifyEnsip28Association({
        normalizedName,
        chainId: options.chainId,
        expectedAddress: targetExpected,
        accountListValue,
        accountProofValue,
        ...(client.verifyMessage ? { verifyMessageFn: client.verifyMessage } : {}),
      });
      if (ensip28Result.reason) {
        reasons.push(ensip28Result.reason);
      }

      // ENSIP-25
      let ensip25: Ensip25Verification;
      if (ensip25Resolution.state === 'missing') {
        records.push({
          key: 'agent-registration[<registry-erc7930>][<agentId>]',
          value: null,
          standard: 'ENSIP-25 (registry/id required)',
        });
        reasons.push('ensip25_registry_inputs_missing');
        ensip25 = {
          evaluated: false,
          verified: false,
          key: null,
          registryErc7930: null,
          registryChainId: null,
          registryAddress: null,
          agentId: null,
          value: null,
        };
      } else if (ensip25Resolution.state === 'invalid') {
        records.push({
          key: 'agent-registration[<invalid-registry>][<invalid-agentId>]',
          value: null,
          standard: 'ENSIP-25',
        });
        reasons.push('invalid_ensip25_registry_inputs');
        ensip25 = {
          evaluated: false,
          verified: false,
          key: null,
          registryErc7930: null,
          registryChainId: null,
          registryAddress: null,
          agentId: null,
          value: null,
        };
      } else {
        const ensip25Value = recordValues.get(ensip25Resolution.key) ?? null;
        records.push({
          key: ensip25Resolution.key,
          value: ensip25Value,
          standard: 'ENSIP-25',
        });
        const ensip25Verified = Boolean(ensip25Value && ensip25Value.trim().length > 0);
        if (!ensip25Verified) {
          reasons.push('missing_agent_registration');
        }
        ensip25 = {
          evaluated: true,
          verified: ensip25Verified,
          key: ensip25Resolution.key,
          registryErc7930: ensip25Resolution.registryErc7930,
          registryChainId: ensip25Resolution.registryChainId,
          registryAddress: ensip25Resolution.registryAddress,
          agentId: ensip25Resolution.agentId,
          value: ensip25Value,
        };
      }

      let permissions: EnsPermissionCheckResult | undefined;
      if (lookupOptions?.actor && authorityReader) {
        permissions = await checkEnsRecordUpdatePermission({
          name: normalizedName,
          actor: lookupOptions.actor,
          keys: lookupOptions.updateKeys ?? ['agent-context', 'agent-endpoint[web]', 'payment-preference'],
          ...(lookupOptions.allowedDelegateKeys ? { allowedDelegateKeys: lookupOptions.allowedDelegateKeys } : {}),
          authority: authorityReader,
          chainId: options.chainId as 1 | 11155111,
          rpcUrl: options.rpcUrl,
        });
      }

      return {
        verified: reasons.length === 0,
        normalizedName,
        address,
        endpoint,
        payment,
        paymentPreferences: ensip31.entries,
        paymentReceivers,
        ensip25,
        ensip26,
        ensip28: ensip28Result.verification,
        ensip31,
        ...(permissions ? { permissions } : {}),
        records,
        reasons,
        resolvedAt: new Date().toISOString(),
      };
    },
  };
}
