import { createApp } from './app.js';
import { createPrivateKey, randomBytes } from 'node:crypto';
import { createPool } from './db.js';
import { createEncryptedSnapshotStorage } from './projects/snapshot-storage.js';
import { createHederaDepositVerifier, createHieroEconomicsRuntimeFromEnvironment, createResourceProviderDeliveryVerifierFromEnvironment } from '@agentseal/hedera';
import { createUniswapTreasuryFromEnvironment } from '@agentseal/billing/uniswap';
import { createEnsObserverResolver } from '@agentseal/ens';
import { createHieroHcsAdapterFromEnvironment } from '@agentseal/recorder/hedera';
import { EncryptedEvidenceVault } from '@agentseal/recorder';
import { resolve } from 'node:path';
import { createGcpTaskRunner } from './tasks/gcp-runner.js';
import { createObserverAdapterFromEnvironment } from './tasks/observer-adapter.js';

const pool = createPool();
const snapshotKey = process.env.AGENTSEAL_SNAPSHOT_KEY;
const snapshotDirectory = process.env.AGENTSEAL_SNAPSHOT_DIR;
const snapshotStorage = snapshotKey && snapshotDirectory
  ? createEncryptedSnapshotStorage({ directory: snapshotDirectory, key: Buffer.from(snapshotKey, 'base64') })
  : undefined;
const recorderEvidenceKeyRaw = process.env.AGENTSEAL_RECORDER_EVIDENCE_KEY;
let evidenceVault: EncryptedEvidenceVault | undefined;
if (recorderEvidenceKeyRaw) {
  const evidenceKey = Buffer.from(recorderEvidenceKeyRaw, 'base64');
  if (evidenceKey.length !== 32 || evidenceKey.toString('base64') !== recorderEvidenceKeyRaw) throw new Error('AGENTSEAL_RECORDER_EVIDENCE_KEY must be a canonical base64-encoded 32-byte key.');
  evidenceVault = new EncryptedEvidenceVault(resolve(process.env.AGENTSEAL_RECORDER_EVIDENCE_DIR ?? './var/recorder-evidence'), evidenceKey);
}
const releaseSigningKeyRaw = process.env.AGENTSEAL_RELEASE_SIGNING_KEY;
let releaseSigningKey;
if (releaseSigningKeyRaw) {
  try { releaseSigningKey = createPrivateKey(Buffer.from(releaseSigningKeyRaw, 'base64').toString('utf8')); }
  catch { throw new Error('AGENTSEAL_RELEASE_SIGNING_KEY must contain a base64-encoded Ed25519 private-key PEM.'); }
  if (releaseSigningKey.asymmetricKeyType !== 'ed25519') throw new Error('AGENTSEAL_RELEASE_SIGNING_KEY must be an Ed25519 private key.');
}
const network = process.env.AGENTSEAL_HEDERA_NETWORK;
const tokenId = process.env.AGENTSEAL_HEDERA_TOKEN_ID;
const recipientsRaw = process.env.AGENTSEAL_HEDERA_TENANT_RECIPIENTS;
const externalPayersRaw = process.env.AGENTSEAL_HEDERA_EXTERNAL_PAYERS;
let depositVerifier;
if (network && tokenId && recipientsRaw && externalPayersRaw) {
  if (network !== 'testnet' && network !== 'mainnet') throw new Error('Hedera deposit verification requires an explicit supported network.');
  let recipients: Record<string, string>;
  let externalPayers: Record<string, string[]>;
  try { recipients = JSON.parse(recipientsRaw) as Record<string, string>; }
  catch { throw new Error('The Hedera tenant recipient map must be valid JSON.'); }
  try { externalPayers = JSON.parse(externalPayersRaw) as Record<string, string[]>; }
  catch { throw new Error('The Hedera external payer map must be valid JSON.'); }
  depositVerifier = createHederaDepositVerifier({
    network,
    mirrorNodeBaseUrl: network === 'testnet' ? 'https://testnet.mirrornode.hedera.com' : 'https://mainnet-public.mirrornode.hedera.com',
    tokenId,
    tokenDecimals: Number(process.env.AGENTSEAL_HEDERA_TOKEN_DECIMALS ?? 6),
    recipientsByTenant: recipients,
    externalPayersByTenant: externalPayers,
  });
}
const ensChainId = process.env.AGENTSEAL_ENS_CHAIN_ID ? Number(process.env.AGENTSEAL_ENS_CHAIN_ID) : undefined;
const ensRpcUrl = process.env.AGENTSEAL_ENS_RPC_URL;
const ensAddress = process.env.AGENTSEAL_ENS_OBSERVER_ADDRESS;
let ensResolver;
if (ensChainId || ensRpcUrl || ensAddress) {
  if ((ensChainId !== 1 && ensChainId !== 11155111) || !ensRpcUrl || !ensAddress) throw new Error('ENS lookup requires an explicit mainnet/Sepolia chain, HTTPS RPC URL, and expected observer address.');
  ensResolver = createEnsObserverResolver({ chainId: ensChainId, rpcUrl: ensRpcUrl, expectedAddress: ensAddress });
}
const hcsEnvironmentKeys = ['HEDERA_NETWORK','HEDERA_OPERATOR_ACCOUNT_ID','HEDERA_OPERATOR_PRIVATE_KEY','HEDERA_EVIDENCE_TOPIC_ID','HEDERA_MIRROR_NODE_URL'];
const hcsConfigured = hcsEnvironmentKeys.some((name) => Boolean(process.env[name]));
const hcsRuntime = hcsConfigured ? createHieroHcsAdapterFromEnvironment() : undefined;
const recorderIngestToken = process.env.AGENTSEAL_RECORDER_INGEST_TOKEN;
const auditIngestToken = process.env.AGENTSEAL_AUDIT_INGEST_TOKEN ?? randomBytes(32).toString('base64url');
const auditObserver = createObserverAdapterFromEnvironment();
const gcpRunnerEnabled = process.env.AGENTSEAL_GCP_RUNNER_ENABLED === 'true';
if (gcpRunnerEnabled && (!evidenceVault || !recorderIngestToken || !hcsRuntime)) throw new Error('The GCP runner requires encrypted recorder retention, an internal ingest token, and a verified HCS publisher.');
const smokeProjectIds = (process.env.AGENTSEAL_GCP_SMOKE_PROJECT_IDS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
const taskRunner = gcpRunnerEnabled ? createGcpTaskRunner({ evidenceDirectory: resolve(process.env.AGENTSEAL_GCP_EVIDENCE_DIR ?? './.agentseal/evidence/M05/live-run'), smokeProjectIds, verifierPath: resolve(process.env.AGENTSEAL_GCP_VERIFIER_PATH ?? './.agentseal/evidence/M05/trusted-smoke-test.py'), recorderReady: true, ...(evidenceVault ? { recorderVault: evidenceVault } : {}) }) : undefined;
const economicsNetwork = process.env.HEDERA_NETWORK === 'mainnet' ? 'mainnet' : 'testnet';
const economicsOperatorTenantIds = (process.env.AGENTSEAL_ECONOMICS_OPERATOR_TENANT_IDS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
const hederaEconomicsRuntime = createHieroEconomicsRuntimeFromEnvironment();
const hederaDeliveryVerifier = createResourceProviderDeliveryVerifierFromEnvironment();
const uniswapTreasury = createUniswapTreasuryFromEnvironment();
const app = createApp({ pool, ...(snapshotStorage ? { snapshotStorage } : {}), ...(evidenceVault ? { evidenceVault } : {}), ...(releaseSigningKey ? { releaseSigningKey } : {}), ...(depositVerifier ? { depositVerifier } : {}), ...(taskRunner ? { taskRunner } : {}), ...(ensResolver ? { ensResolver } : {}), ...(recorderIngestToken ? { recorderIngestToken } : {}), auditIngestToken, autoAudit: true, ...(auditObserver ? { auditObserver } : {}), ...(hcsRuntime ? { hcsAdapter: hcsRuntime.adapter, hcsTopicId: process.env.HEDERA_EVIDENCE_TOPIC_ID! } : {}), economics: { network: economicsNetwork, ...(economicsOperatorTenantIds.length ? { operatorTenantIds: economicsOperatorTenantIds } : {}), ...(hederaEconomicsRuntime ? { nativeSigner: hederaEconomicsRuntime.signer } : {}), ...(hederaEconomicsRuntime?.hcsPublisher ? { hcsPublisher: hederaEconomicsRuntime.hcsPublisher, hcsTopicId: hederaEconomicsRuntime.hcsPublisher.topicId } : {}), ...(hederaDeliveryVerifier ? { deliveryVerifier: hederaDeliveryVerifier } : {}) }, ...(uniswapTreasury ? { uniswapTreasury } : {}) });
if (hcsRuntime) app.addHook('onClose', async () => hcsRuntime.close());
if (hederaEconomicsRuntime) app.addHook('onClose', async () => hederaEconomicsRuntime.close());

try {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen({ port, host });
  app.log.info({ host, port }, 'AgentSeal API listening');
} catch {
  hcsRuntime?.close();
  hederaEconomicsRuntime?.close();
  await pool.end();
  process.exitCode = 1;
}
