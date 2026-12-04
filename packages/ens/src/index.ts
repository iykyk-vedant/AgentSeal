import { createPublicClient, http } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';

export interface EnsRecordClient {
  normalize(name: string): string;
  resolveAddress(name: string): Promise<string | null>;
  resolveText(name: string, key: string): Promise<string | null>;
}
export interface EnsLookup {
  verified: boolean;
  normalizedName: string;
  address: string | null;
  endpoint: string | null;
  payment: { chain: string; asset: string } | null;
  records: { key: string; value: string | null; standard: string }[];
  reasons: string[];
  resolvedAt: string;
}
function validPaymentPreference(value: string | null): boolean {
  if (!value || !/^0x(?:[0-9a-fA-F]{2})+$/.test(value)) return false;
  const bytes = value.slice(2);
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset < 10 || bytes.slice(offset, offset + 4) !== '0001') return false;
    offset += 8;
    const chainReferenceLength = Number.parseInt(bytes.slice(offset, offset + 2), 16);
    offset += 2;
    const chainReferenceHexLength = chainReferenceLength * 2;
    if (bytes.length - offset < chainReferenceHexLength + 2) return false;
    offset += chainReferenceHexLength;
    const addressLength = Number.parseInt(bytes.slice(offset, offset + 2), 16);
    offset += 2;
    const addressHexLength = addressLength * 2;
    if (chainReferenceLength === 0 && addressLength === 0) return false;
    if (bytes.length - offset < addressHexLength) return false;
    offset += addressHexLength;
  }
  return offset === bytes.length;
}
export function createEnsObserverResolver(options: { chainId: number; rpcUrl: string; expectedAddress: string; client?: EnsRecordClient }) {
  if (options.chainId !== 1 && options.chainId !== 11155111) throw new Error('ENS chain configuration must target Ethereum mainnet or Sepolia.');
  let rpc: URL;
  try { rpc = new URL(options.rpcUrl); } catch { throw new Error('ENS RPC URL must be absolute HTTPS.'); }
  if (rpc.protocol !== 'https:' || rpc.username || rpc.password || rpc.hash) throw new Error('ENS RPC URL must use HTTPS without embedded credentials or a fragment.');
  if (!/^0x[a-fA-F0-9]{40}$/.test(options.expectedAddress)) throw new Error('Expected observer address is invalid.');
  const client: EnsRecordClient = options.client ?? (() => {
    const publicClient = createPublicClient({ chain: options.chainId === 1 ? mainnet : sepolia, transport: http(options.rpcUrl) });
    return {
      normalize,
      async resolveAddress(name) { return await publicClient.getEnsAddress({ name: normalize(name), strict: true }) ?? null; },
      async resolveText(name, key) { return await publicClient.getEnsText({ name: normalize(name), key, strict: true }) ?? null; },
    };
  })();
  return {
    async lookup(inputName: string): Promise<EnsLookup> {
      let normalizedName: string;
      try { normalizedName = client.normalize(inputName); }
      catch { return { verified: false, normalizedName: '', address: null, endpoint: null, payment: null, records: [], reasons: ['invalid_name'], resolvedAt: new Date().toISOString() }; }
      const expectedLower = options.expectedAddress.toLowerCase();
      const accountListKey = 'accounts[' + options.chainId + ']';
      const accountProofKey = 'accounts[' + options.chainId + '][' + expectedLower + ']';
      const ensip25TemplateKey = 'agent-registration[<registry-erc7930>][<agentId>]';
      const keys = [
        ['agent-context', 'ENSIP-26'],
        ['agent-endpoint[web]', 'ENSIP-26'],
        ['payment-preference', 'ENSIP-31'],
        [accountListKey, 'ENSIP-28'],
        [accountProofKey, 'ENSIP-28'],
        ['com.agentseal.endpoint', 'AgentSeal legacy'],
        ['com.agentseal.payment.chain', 'AgentSeal legacy'],
        ['com.agentseal.payment.asset', 'AgentSeal legacy'],
      ] as const;
      const [address, ...values] = await Promise.all([
        client.resolveAddress(normalizedName),
        ...keys.map(([key]) => client.resolveText(normalizedName, key)),
      ]);
      const recordValues = new Map(keys.map(([key], index) => [key, values[index] ?? null]));
      const agentContext = recordValues.get('agent-context') ?? null;
      const standardEndpointValue = recordValues.get('agent-endpoint[web]') ?? null;
      const standardPaymentPreference = recordValues.get('payment-preference') ?? null;
      const legacyEndpointValue = recordValues.get('com.agentseal.endpoint') ?? null;
      const paymentChain = recordValues.get('com.agentseal.payment.chain') ?? null;
      const paymentAsset = recordValues.get('com.agentseal.payment.asset') ?? null;
      const records = [
        { key: 'addr (coinType 60)', value: address, standard: 'ENSIP-9' },
        ...keys.map(([key, standard]) => ({ key, value: recordValues.get(key) ?? null, standard })),
        { key: ensip25TemplateKey, value: null, standard: 'ENSIP-25 (registry/id required)' },
      ];
      const reasons: string[] = [];
      if (!address || address.toLowerCase() !== expectedLower) reasons.push('address_mismatch');
      if (!agentContext) reasons.push('missing_agent_context');
      let endpoint: string | null = null;
      try {
        const parsed = new URL(standardEndpointValue ?? '');
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) endpoint = parsed.toString();
      } catch { /* Keep standard endpoint unverified. */ }
      if (!endpoint) {
        try {
          const parsed = new URL(legacyEndpointValue ?? '');
          if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) endpoint = parsed.toString();
        } catch { /* Keep legacy endpoint visible only in its record row. */ }
        reasons.push('missing_agent_endpoint_web');
      }
      if (!validPaymentPreference(standardPaymentPreference)) reasons.push(standardPaymentPreference ? 'invalid_payment_preference_record' : 'missing_payment_preference');
      const chainAllowed = paymentChain === 'hedera-mainnet' || paymentChain === 'hedera-testnet';
      const assetAllowed = paymentAsset === 'HBAR' || /^0\.0\.\d+$/.test(paymentAsset ?? '');
      const payment = chainAllowed && assetAllowed ? { chain: paymentChain!, asset: paymentAsset! }
        : validPaymentPreference(standardPaymentPreference) ? { chain: 'ENSIP-31', asset: standardPaymentPreference! } : null;
      if (!payment && !reasons.includes('missing_payment_preference')) reasons.push('invalid_payment_preference');
      if (!recordValues.get(accountListKey) || !recordValues.get(accountProofKey)) reasons.push('missing_account_association_proof');
      reasons.push('ensip25_registry_inputs_missing');
      return { verified: reasons.length === 0, normalizedName, address, endpoint, payment, records, reasons, resolvedAt: new Date().toISOString() };
    },
  };
}
