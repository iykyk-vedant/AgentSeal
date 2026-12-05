import { createPublicClient, encodeAbiParameters, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createEnsip28ConsentProof } from './ensip.js';
import { encodeErc7930EvmAddress } from './erc7930.js';
import { executeEnsRecordUpdate, type EnsRecordUpdateReceipt, type EnsTextUpdateInput } from './update.js';

export interface SepoliaAgentSealUpdateConfig {
  rpcUrl: string;
  privateKey: string;
  name?: string;
  agentContext: string;
  webEndpoint: string;
  paymentPreferences: { chainId: number; address?: string }[];
  registry?: { chainId: number; address: string; agentId: string };
  expiresAt?: string;
}

export async function updateAgentSealSepoliaRecords(config: SepoliaAgentSealUpdateConfig): Promise<EnsRecordUpdateReceipt> {
  const name = config.name ?? 'agentseal.eth';
  const chainId = 11155111 as const;
  const account = privateKeyToAccount(config.privateKey as `0x${string}`);
  const paymentPreferenceHex = `0x${config.paymentPreferences
    .map((pref) => encodeErc7930EvmAddress(pref).slice(2))
    .join('')}`;
  const proof = await createEnsip28ConsentProof({
    name,
    chainId,
    account,
    ...(config.expiresAt ? { expiresAt: config.expiresAt } : {}),
  });

  const updates: EnsTextUpdateInput[] = [
    { key: 'agent-context', value: config.agentContext },
    { key: 'agent-endpoint[web]', value: config.webEndpoint },
    { key: 'payment-preference', value: paymentPreferenceHex },
    { key: `accounts[${chainId}]`, value: encodeAbiParameters([{ type: 'address' }], [account.address]) },
    { key: `accounts[${chainId}][${account.address.toLowerCase()}]`, value: proof },
  ];

  if (config.registry) {
    const erc7930 = encodeErc7930EvmAddress({
      chainId: config.registry.chainId,
      address: config.registry.address,
    });
    updates.push({
      key: `agent-registration[${erc7930}][${config.registry.agentId}]`,
      value: '1',
    });
  }

  return executeEnsRecordUpdate({
    chainId,
    rpcUrl: config.rpcUrl,
    name,
    privateKey: config.privateKey,
    updates,
  });
}

// Optional CLI entrypoint: node --import tsx packages/ens/src/sepolia-update.ts
if (process.argv[1]?.endsWith('sepolia-update.ts') || process.argv[1]?.endsWith('sepolia-update.js')) {
  const rpcUrl = process.env.ENS_RPC_URL;
  const privateKey = process.env.ENS_PRIVATE_KEY;
  const webEndpoint = process.env.ENS_WEB_ENDPOINT;
  if (!rpcUrl || !privateKey || !webEndpoint) {
    console.error('Missing required env: ENS_RPC_URL, ENS_PRIVATE_KEY, ENS_WEB_ENDPOINT');
    process.exitCode = 1;
  } else {
    const publicClient = createPublicClient({ transport: http(rpcUrl) });
    void publicClient;
    updateAgentSealSepoliaRecords({
      rpcUrl,
      privateKey,
      name: process.env.ENS_NAME ?? 'agentseal.eth',
      agentContext: process.env.ENS_AGENT_CONTEXT ?? 'AgentSeal verifiable coding security observer',
      webEndpoint,
      paymentPreferences: [{ chainId: Number(process.env.ENS_PAYMENT_CHAIN_ID ?? '8453'), ...(process.env.ENS_PAYMENT_TOKEN ? { address: process.env.ENS_PAYMENT_TOKEN } : {}) }],
      ...(process.env.ENS_REGISTRY_CHAIN_ID && process.env.ENS_REGISTRY_ADDRESS && process.env.ENS_AGENT_ID
        ? {
          registry: {
            chainId: Number(process.env.ENS_REGISTRY_CHAIN_ID),
            address: process.env.ENS_REGISTRY_ADDRESS,
            agentId: process.env.ENS_AGENT_ID,
          },
        }
        : {}),
    }).then((receipt) => {
      console.log(JSON.stringify(receipt, null, 2));
    }).catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
  }
}
