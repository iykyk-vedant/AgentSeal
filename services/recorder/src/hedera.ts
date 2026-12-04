import { AccountId, Client, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import type { HcsCommitmentAdapter, HcsConsensusReceipt } from './index.js';

interface MirrorTopicMessage {
  topic_id?: string;
  sequence_number?: number;
  consensus_timestamp?: string;
  message?: string;
}

export interface HieroHcsAdapterOptions {
  client: Client;
  mirrorNodeBaseUrl: string;
  fetcher?: typeof fetch;
  attempts?: number;
  delayMs?: number;
}

export function createHieroHcsAdapter(options: HieroHcsAdapterOptions): HcsCommitmentAdapter {
  const base = new URL(options.mirrorNodeBaseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Mirror Node URL must be a clean HTTPS base URL.');
  const fetcher = options.fetcher ?? fetch;
  const attempts = options.attempts ?? 8;
  const delayMs = options.delayMs ?? 1500;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 30 || !Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 5000) throw new Error('Invalid bounded Mirror Node retry policy.');

  return {
    async submit(topicId, message) {
      if (!/^0\.0\.[1-9]\d{0,9}$/.test(topicId)) throw new Error('Invalid HCS topic ID.');
      if (Buffer.byteLength(message, 'utf8') > 1024) throw new Error('HCS commitment exceeds the safe single-message size.');
      const response = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(Buffer.from(message, 'utf8')).execute(options.client);
      const [receipt, record] = await Promise.all([response.getReceipt(options.client), response.getRecord(options.client)]);
      if (receipt.status.toString() !== 'SUCCESS' || !receipt.topicSequenceNumber) throw new Error(`HCS transaction did not produce a successful topic receipt (${receipt.status.toString()}).`);
      const result: HcsConsensusReceipt = {
        topicId,
        sequenceNumber: Number(receipt.topicSequenceNumber.toString()),
        consensusTimestamp: record.consensusTimestamp.toString(),
        message,
        transactionId: response.transactionId.toString(),
      };
      if (!Number.isSafeInteger(result.sequenceNumber) || result.sequenceNumber < 1) throw new Error('HCS receipt returned an invalid topic sequence.');
      const confirmed = await this.verifyReceipt(result, { topicId, message });
      if (!confirmed) throw new Error('HCS Mirror Node did not confirm the exact submitted commitment.');
      return result;
    },

    async verifyReceipt(receipt, expected) {
      if (receipt.topicId !== expected.topicId || receipt.message !== expected.message || !Number.isSafeInteger(receipt.sequenceNumber)) return false;
      const url = new URL(`/api/v1/topics/${encodeURIComponent(expected.topicId)}/messages/${receipt.sequenceNumber}`, base);
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          const response = await fetcher(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
          if (response.ok) {
            const message = await response.json() as MirrorTopicMessage;
            const decoded = Buffer.from(message.message ?? '', 'base64').toString('utf8');
            return message.topic_id === expected.topicId
              && message.sequence_number === receipt.sequenceNumber
              && message.consensus_timestamp === receipt.consensusTimestamp
              && decoded === expected.message;
          }
          if (response.status !== 404 && response.status < 500) return false;
        } catch { /* A transient Mirror Node delay is retried within the caller's bounded budget. */ }
        if (attempt + 1 < attempts && delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return false;
    },
  };
}

export function createHieroHcsAdapterFromEnvironment(env: NodeJS.ProcessEnv = process.env): { adapter: HcsCommitmentAdapter; close(): void } {
  const network = env.HEDERA_NETWORK;
  const accountId = env.HEDERA_OPERATOR_ACCOUNT_ID;
  const privateKey = env.HEDERA_OPERATOR_PRIVATE_KEY;
  const topicId = env.HEDERA_EVIDENCE_TOPIC_ID;
  const mirrorNodeBaseUrl = env.HEDERA_MIRROR_NODE_URL;
  if (network !== 'testnet' && network !== 'mainnet') throw new Error('HEDERA_NETWORK must be explicitly testnet or mainnet.');
  if (!accountId || !privateKey || !topicId || !mirrorNodeBaseUrl) throw new Error('Hedera account, key, evidence topic, and Mirror Node configuration are required.');
  if (!/^0\.0\.[1-9]\d{0,9}$/.test(topicId)) throw new Error('Invalid HCS evidence topic ID.');
  const mirrorHost = new URL(mirrorNodeBaseUrl).hostname.toLowerCase();
  const expectedMirrorHost = network === 'testnet' ? 'testnet.mirrornode.hedera.com' : 'mainnet-public.mirrornode.hedera.com';
  if (mirrorHost !== expectedMirrorHost) throw new Error('Mirror Node host does not match the selected Hedera network.');
  const client = network === 'testnet' ? Client.forTestnet() : Client.forMainnet();
  client.setOperator(AccountId.fromString(accountId), PrivateKey.fromString(privateKey));
  return { adapter: createHieroHcsAdapter({ client, mirrorNodeBaseUrl }), close: () => client.close() };
}
