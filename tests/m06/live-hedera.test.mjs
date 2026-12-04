import test from 'node:test';
import { createHieroHcsAdapterFromEnvironment } from '../../services/recorder/src/hedera.ts';
import { createHcsCommitmentPublisher } from '../../services/recorder/src/index.ts';

const authorized = process.env.AGENTSEAL_LIVE_HEDERA_APPROVED === 'yes';
test('M06-T07 authorized HCS submission is confirmed by the selected network Mirror Node', { skip: !authorized }, async () => {
  const { adapter, close } = createHieroHcsAdapterFromEnvironment();
  try {
    const publisher = createHcsCommitmentPublisher(adapter, process.env.HEDERA_EVIDENCE_TOPIC_ID);
    const expected = { sessionCommitment: 'f'.repeat(64), firstSequence: 1, lastSequence: 1, count: 1, batchRoot: 'e'.repeat(64) };
    const receipt = await publisher.submit(expected);
    if (!(await publisher.verify(receipt, expected))) throw new Error('Live HCS commitment did not verify against the Mirror Node.');
    if (!receipt.topicId || receipt.sequenceNumber < 1 || !receipt.consensusTimestamp) throw new Error('Live HCS receipt is incomplete.');
  } finally { close(); }
});
