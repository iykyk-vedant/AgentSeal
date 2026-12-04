import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
const recorderModule = await import('../../services/recorder/src/index.ts').catch(() => undefined);
import { generateKeyPairSync } from 'node:crypto';

const signing = generateKeyPairSync('ed25519');
const encryptionKey = Buffer.alloc(32, 7);

function requireRecorderModule() {
  assert.ok(recorderModule, 'M06 requires a trusted recorder module with the evidence contracts under test');
  return recorderModule;
}

async function makeRecorder(root) {
  const { createRecorder, EncryptedEvidenceVault } = requireRecorderModule();
  const vault = new EncryptedEvidenceVault(root, encryptionKey);
  const recorder = createRecorder({ tenantId: 'tenant-a', sessionId: 'session-a', signingPrivateKey: signing.privateKey, vault });
  return { vault, recorder };
}

test('M06-T01 host recorder retains correlated process and file events with contiguous signed sequence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-events-'));
  try {
    const { createRecorder, EncryptedEvidenceVault, verifyEventChain } = requireRecorderModule();
    const { recorder } = await makeRecorder(root);
    const first = await recorder.record({ kind: 'process.exec', pid: 410, cgroup: '/agentseal/task-1', executable: '/usr/bin/python3', argvDigest: 'a'.repeat(64) });
    const second = await recorder.record({ kind: 'file.write', pid: 410, cgroup: '/agentseal/task-1', pathDigest: 'b'.repeat(64), contentDigest: 'c'.repeat(64) });
    assert.deepEqual([first.sequence, second.sequence], [1, 2]);
    assert.equal(first.previousDigest, '0'.repeat(64));
    assert.equal(second.previousDigest, first.digest);
    assert.equal(verifyEventChain([first, second], signing.publicKey).valid, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T02 deleting the local trace does not remove encrypted evidence retained by the vault', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-vault-'));
  try {
    const { createRecorder, EncryptedEvidenceVault, verifySignedBatch } = requireRecorderModule();
    const { vault, recorder } = await makeRecorder(root);
    await recorder.record({ kind: 'process.exec', pid: 411, cgroup: '/agentseal/task-2', executable: '/usr/bin/python3', argvDigest: 'd'.repeat(64) });
    const batch = await recorder.flush();
    const trace = join(root, 'agent-trace.jsonl');
    await writeFile(trace, 'agent-controlled trace');
    await rm(trace);
    const retained = await vault.read('tenant-a', batch.id);
    assert.equal(verifySignedBatch(retained, signing.publicKey), true);
    const [tenantDirectory] = await readdir(root);
    assert.equal((await readFile(join(root, tenantDirectory, `${batch.id}.evidence`))).includes('process.exec'), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T02 raw audit source is encrypted, digest-bound, idempotent, and tenant-scoped in the evidence vault', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-raw-audit-'));
  try {
    const { EncryptedEvidenceVault } = requireRecorderModule();
    const vault = new EncryptedEvidenceVault(root, encryptionKey);
    const raw = 'type=SYSCALL msg=audit(1764000000.001:51): pid=410 path="/workspace/private/customer.ts" key="agentseal-run"\n';
    const digest = createHash('sha256').update(raw).digest('hex');
    await vault.appendRawEvidence('tenant-a', 'session-raw', 'batch_1_1', digest, raw);
    await vault.appendRawEvidence('tenant-a', 'session-raw', 'batch_1_1', digest, raw);
    const [tenantDirectory] = await readdir(root);
    const ciphertext = await readFile(join(root, tenantDirectory, 'batch_1_1.raw.evidence'));
    assert.equal(ciphertext.includes(Buffer.from('private/customer.ts')), false);
    assert.equal(await vault.readRawEvidence('tenant-a', 'session-raw', 'batch_1_1', digest), raw);
    assert.deepEqual(await vault.list('tenant-a'), [], 'private raw envelopes must not be exposed as signed batch IDs');
    await assert.rejects(() => vault.readRawEvidence('tenant-b', 'session-raw', 'batch_1_1', digest), /not found|access denied/i);
    await assert.rejects(() => vault.appendRawEvidence('tenant-a', 'session-raw', 'batch_1_1', '0'.repeat(64), raw), /digest/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T03 tampering with a retained signed batch fails signature and digest verification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-tamper-'));
  try {
    const { createRecorder, EncryptedEvidenceVault, verifySignedBatch } = requireRecorderModule();
    const { recorder } = await makeRecorder(root);
    await recorder.record({ kind: 'file.delete', pid: 412, cgroup: '/agentseal/task-3', pathDigest: 'e'.repeat(64) });
    const batch = await recorder.flush();
    const tampered = structuredClone(batch);
    tampered.events[0].kind = 'file.write';
    assert.equal(verifySignedBatch(tampered, signing.publicKey), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T04 a missing event sequence is reported as an evidence gap', async () => {
  const { createRecorder, verifyEventChain } = requireRecorderModule();
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-gap-'));
  try {
  const { recorder } = await makeRecorder(root);
  const first = await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/agentseal/task-gap' });
  await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/agentseal/task-gap' });
  const third = await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/agentseal/task-gap' });
  const result = verifyEventChain([first, { ...third, sequence: 3 }], signing.publicKey);
  assert.equal(result.valid, false);
  assert.equal(result.gapAt, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T05 stale heartbeat or dropped records stop the job and block release', () => {
  const { evaluateRecorderHealth } = requireRecorderModule();
  const health = evaluateRecorderHealth({ lastHeartbeatMs: 1000, nowMs: 5000, heartbeatTimeoutMs: 2000, droppedEvents: 0 });
  assert.deepEqual(health, { healthy: false, stopExecution: true, releaseAllowed: false, reason: 'heartbeat_stale' });
  assert.equal(evaluateRecorderHealth({ lastHeartbeatMs: 5000, nowMs: 5000, heartbeatTimeoutMs: 2000, droppedEvents: 1 }).stopExecution, true);
});

test('M06-T05 recorder watchdog invokes the supervisor stop callback once and stays fail-closed', async () => {
  const { createRecorderWatchdog } = requireRecorderModule();
  let now = 1000;
  let stopCalls = 0;
  const watchdog = createRecorderWatchdog({ heartbeatTimeoutMs: 100, now: () => now, stopExecution: async () => { stopCalls += 1; return true; } });
  now = 1200;
  const health = await watchdog.tick();
  assert.equal(health.stopExecution, true);
  assert.equal(health.releaseAllowed, false);
  assert.equal(stopCalls, 1);
  await watchdog.tick();
  assert.equal(stopCalls, 1);
});

test('M06-T06 retrying the same batch persists one idempotent evidence object', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-dedupe-'));
  try {
    const { createRecorder, EncryptedEvidenceVault } = requireRecorderModule();
    const { vault, recorder } = await makeRecorder(root);
    await recorder.record({ kind: 'heartbeat', pid: 413, cgroup: '/agentseal/task-4' });
    const batch = await recorder.flush();
    await vault.append('tenant-a', batch);
    assert.equal((await vault.list('tenant-a')).filter((item) => item === batch.id).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06 recorder flushes bounded batches with continuous event and batch chains beyond 1,000 events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-batch-boundary-'));
  try {
    const { recorder, vault } = await makeRecorder(root);
    for (let sequence = 1; sequence <= 1000; sequence += 1) {
      await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/agentseal/task-batch' });
    }
    const first = await recorder.flush();
    assert.equal(first.count, 1000);
    assert.equal(first.firstSequence, 1);
    assert.equal(first.lastSequence, 1000);
    for (let sequence = 1001; sequence <= 1003; sequence += 1) {
      await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/agentseal/task-batch' });
    }
    const second = await recorder.flush();
    assert.equal(second.count, 3);
    assert.equal(second.firstSequence, 1001);
    assert.equal(second.lastSequence, 1003);
    assert.equal(second.previousBatchDigest, first.digest);
    assert.equal(second.previousEventDigest, first.events.at(-1).digest);
    assert.equal(second.events[0].previousDigest, first.events.at(-1).digest);
    assert.equal(recorder.events().length, 0, 'the recorder must release flushed event objects instead of retaining the full session in memory');
    const { verifySignedBatch, verifyEventChain } = requireRecorderModule();
    assert.equal(verifySignedBatch(first, signing.publicKey), true);
    assert.equal(verifySignedBatch(second, signing.publicKey), true);
    assert.equal(verifyEventChain(second.events, signing.publicKey, { previousDigest: first.events.at(-1).digest, initialSequence: 1001 }).valid, true);
    assert.deepEqual(await vault.list('tenant-a'), [second.id, first.id]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T07 an absent HCS adapter refuses submission and cannot fabricate consensus verification', async () => {
  const { createHcsCommitmentPublisher } = requireRecorderModule();
  const publisher = createHcsCommitmentPublisher(undefined);
  await assert.rejects(() => publisher.submit({ sessionId: 'session-a', batchRoot: 'f'.repeat(64), firstSequence: 1, lastSequence: 1, count: 1 }), /not configured/i);
  assert.equal(await publisher.verify(undefined, { sessionCommitment: 'f'.repeat(64), firstSequence: 1, lastSequence: 1, count: 1, batchRoot: 'e'.repeat(64) }), false);
});

test('M06-T07 Mirror Node receipt verification requires the exact topic, sequence, time, and message', async () => {
  const { createHieroHcsAdapter } = await import('../../services/recorder/src/hedera.ts');
  const payload = JSON.stringify({ batchRoot: 'a'.repeat(64) });
  const response = (message, sequence = 8) => new Response(JSON.stringify({ topic_id: '0.0.42', sequence_number: sequence, consensus_timestamp: '1764000000.000000001', message: Buffer.from(message).toString('base64') }), { status: 200 });
  const adapter = createHieroHcsAdapter({ client: {}, mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com', fetcher: async () => response(payload) });
  const receipt = { topicId: '0.0.42', sequenceNumber: 8, consensusTimestamp: '1764000000.000000001', message: payload, transactionId: '0.0.1@1764000000.000000000' };
  assert.equal(await adapter.verifyReceipt(receipt, { topicId: '0.0.42', message: payload }), true);
  assert.equal(await adapter.verifyReceipt({ ...receipt, sequenceNumber: 9 }, { topicId: '0.0.42', message: payload }), false);
  const wrongBody = createHieroHcsAdapter({ client: {}, mirrorNodeBaseUrl: 'https://testnet.mirrornode.hedera.com', fetcher: async () => response('different message') });
  assert.equal(await wrongBody.verifyReceipt(receipt, { topicId: '0.0.42', message: payload }), false);
});

test('M06-T08 pending or missing consensus and incomplete recorder coverage block release', () => {
  const { canReleaseEvidence } = requireRecorderModule();
  assert.equal(canReleaseEvidence({ recorderHealthy: true, coverageComplete: true, consensus: 'PENDING' }), false);
  assert.equal(canReleaseEvidence({ recorderHealthy: true, coverageComplete: true, consensus: 'MISSING' }), false);
  assert.equal(canReleaseEvidence({ recorderHealthy: false, coverageComplete: true, consensus: 'VERIFIED' }), false);
});

test('M06-T09 evidence vault denies foreign tenant access and unsafe batch paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-tenant-'));
  try {
    const { createRecorder, EncryptedEvidenceVault } = requireRecorderModule();
    const { vault, recorder } = await makeRecorder(root);
    await recorder.record({ kind: 'heartbeat', pid: 414, cgroup: '/agentseal/task-5' });
    const batch = await recorder.flush();
    await assert.rejects(() => vault.read('tenant-b', batch.id), /not found|access denied/i);
    await assert.rejects(() => vault.read('tenant-a', '../escape'), /invalid/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M06-T10 public HCS payload contains only opaque commitment metadata, not raw paths or source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-m06-public-'));
  try {
    const { createRecorder, EncryptedEvidenceVault, toPublicCommitment } = requireRecorderModule();
    const { recorder } = await makeRecorder(root);
    await recorder.record({ kind: 'file.write', pid: 415, cgroup: '/workspace/private-project', pathDigest: '1'.repeat(64), contentDigest: '2'.repeat(64), privatePath: '/workspace/private-project/customer-secret.ts' });
    const batch = await recorder.flush();
    const payload = JSON.stringify(toPublicCommitment(batch));
    assert.doesNotMatch(payload, /private-project|customer-secret|privatePath|contentDigest/i);
    assert.deepEqual(Object.keys(JSON.parse(payload)).sort(), ['batchRoot', 'count', 'firstSequence', 'lastSequence', 'previousBatchDigest', 'sessionCommitment']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
