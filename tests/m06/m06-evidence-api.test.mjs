import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { app, createTask, fixture, pool } from '../m05/helpers.mjs';
import { createApp } from '../../apps/api/src/app.ts';
import { createRecorder, EncryptedEvidenceVault } from '../../services/recorder/src/index.ts';

test('M06-T09 unauthenticated callers cannot list recorder evidence', async () => {
  const response = await app.inject({ method: 'GET', url: '/v1/evidence' });
  assert.equal(response.statusCode, 401);
});

test('M06-T09 evidence API exposes tenant-scoped recorder status without raw event payloads', async () => {
  const actor = await fixture({ snapshot: false });
  const response = await app.inject({ method: 'GET', url: '/v1/evidence', headers: actor.headers });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { sessions: [] });
});

test('M06-T09 trusted recorder batch ingestion verifies signatures, hides raw fields, deduplicates, and isolates tenants', async () => {
  const actor = await fixture({ snapshot: false });
  const foreign = await fixture({ snapshot: false });
  const task = (await createTask(actor)).json().task;
  await pool.query("UPDATE agentseal.tasks SET state='RUNNING' WHERE id=$1 AND tenant_id=$2", [task.id, actor.tenantId]);
  const sessionId = randomUUID();
  const token = randomBytes(48).toString('base64url');
  const signing = generateKeyPairSync('ed25519');
  const publicKeyPem = signing.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const store = await mkdtemp(join(tmpdir(), 'agentseal-m06-api-vault-'));
  const recorderStore = await mkdtemp(join(tmpdir(), 'agentseal-m06-recorder-vault-'));
  const evidenceVault = new EncryptedEvidenceVault(store, Buffer.alloc(32, 9));
  const recorderVault = new EncryptedEvidenceVault(recorderStore, Buffer.alloc(32, 8));
  const topicId = '0.0.123456';
  const submissions = [];
  const hcsAdapter = {
    async submit(topicId, message) {
      const receipt = { topicId, sequenceNumber: 1, consensusTimestamp: '1764000000.000000001', message, transactionId: '0.0.800@1764000000.000000000' };
      submissions.push(receipt);
      return receipt;
    },
    async verifyReceipt(receipt, expected) { return receipt.topicId === expected.topicId && receipt.message === expected.message; },
  };
  const receiver = createApp({ pool, recorderIngestToken: token, evidenceVault, hcsAdapter, hcsTopicId: topicId });
  try {
    await receiver.ready();
    const headers = { authorization: `Bearer ${token}` };
    const registered = await receiver.inject({ method: 'POST', url: '/v1/internal/evidence/sessions', headers, payload: { id: sessionId, tenantId: actor.tenantId, taskId: task.id, publicKeyPem } });
    assert.equal(registered.statusCode, 201);
    const recorder = createRecorder({ tenantId: actor.tenantId, sessionId, signingPrivateKey: signing.privateKey, vault: recorderVault });
    await recorder.record({ kind: 'process.exec', pid: 420, cgroup: '/sys/fs/cgroup/agentseal/task-x', executable: '/usr/bin/python3', argvDigest: 'a'.repeat(64), result: 'success' });
    await recorder.record({ kind: 'file.write', pid: 420, cgroup: '/sys/fs/cgroup/agentseal/task-x', path: '/workspace/private-project/customer-secret.ts', pathDigest: 'b'.repeat(64), contentDigest: 'c'.repeat(64), result: 'success' });
    const rawAudit = 'type=SYSCALL msg=audit(1764000000.001:51): pid=420 path="/workspace/private-project/customer-secret.ts" key="agentseal-run"\n';
    const rawAuditDigest = createHash('sha256').update(rawAudit).digest('hex');
    const batch = await recorder.flush({ rawEvidenceDigest: rawAuditDigest });
    const stored = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches`, headers, payload: { batch, rawEvidence: rawAudit } });
    assert.equal(stored.statusCode, 201, stored.body);
    assert.deepEqual(await evidenceVault.read(actor.tenantId, batch.id), batch, 'the API ingestion vault must retain the exact signed batch encrypted');
    const vaultDirectory = join(store, createHash('sha256').update(`agentseal:tenant:v1\0${actor.tenantId}`).digest('hex'));
    const encryptedBytes = await (await import('node:fs/promises')).readFile(join(vaultDirectory, `${batch.id}.evidence`));
    assert.equal(encryptedBytes.includes(Buffer.from('customer-secret.ts')), false, 'raw file paths must not be persisted in plaintext');
    assert.equal(await evidenceVault.readRawEvidence(actor.tenantId, sessionId, batch.id, rawAuditDigest), rawAudit);
    const encryptedRaw = await (await import('node:fs/promises')).readFile(join(vaultDirectory, `${batch.id}.raw.evidence`));
    assert.equal(encryptedRaw.includes(Buffer.from('customer-secret.ts')), false, 'raw audit lines must not be persisted in plaintext');
    const duplicate = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches`, headers, payload: { batch, rawEvidence: rawAudit } });
    assert.equal(duplicate.statusCode, 200);
    const commitment = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches/${batch.id}/commitment/submit`, headers });
    assert.equal(commitment.statusCode, 201, commitment.body);
    assert.equal(commitment.json().verificationState, 'VERIFIED');
    assert.equal(submissions.length, 1);
    assert.deepEqual(JSON.parse(submissions[0].message), {
      sessionCommitment: createHash('sha256').update(`agentseal:session:v1\0${sessionId}`).digest('hex'),
      firstSequence: batch.firstSequence, lastSequence: batch.lastSequence, count: batch.count, batchRoot: batch.merkleRoot, previousBatchDigest: batch.previousBatchDigest,
    });
    const commitmentRetry = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches/${batch.id}/commitment/submit`, headers });
    assert.equal(commitmentRetry.statusCode, 200, commitmentRetry.body);
    assert.equal(commitmentRetry.json().duplicate, true);
    assert.equal(submissions.length, 1, 'a verified commitment retry must not submit a second HCS message');
    await recorder.record({ kind: 'heartbeat', pid: 0, cgroup: '/sys/fs/cgroup/agentseal/task-x' });
    const secondRawAudit = 'type=USER_MSG msg=audit(1764000001.001:52): pid=420 key="agentseal-run"\n';
    const secondRawDigest = createHash('sha256').update(secondRawAudit).digest('hex');
    const secondBatch = await recorder.flush({ rawEvidenceDigest: secondRawDigest });
    assert.equal(secondBatch.previousBatchDigest, batch.digest);
    assert.equal(secondBatch.previousEventDigest, batch.events.at(-1).digest);
    const secondStored = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches`, headers, payload: { batch: secondBatch, rawEvidence: secondRawAudit } });
    assert.equal(secondStored.statusCode, 201, secondStored.body);
    const secondCommitment = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/batches/${secondBatch.id}/commitment/submit`, headers });
    assert.equal(secondCommitment.statusCode, 201, secondCommitment.body);
    assert.equal(secondCommitment.json().verificationState, 'VERIFIED');
    assert.equal(submissions.length, 2);
    assert.equal(JSON.parse(submissions[1].message).previousBatchDigest, batch.digest);
    const ownerEvents = await receiver.inject({ method: 'GET', url: `/v1/evidence/${sessionId}/events`, headers: actor.headers });
    assert.equal(ownerEvents.statusCode, 200);
    assert.equal(ownerEvents.json().events.length, 3);
    assert.deepEqual(ownerEvents.json().events.slice(0, 2).map(({ action, executable, outcome, processId, targetFingerprint }) => ({ action, executable, outcome, processId, targetFingerprint })), [
      { action: 'Executed python3', executable: 'python3', outcome: 'success', processId: 420, targetFingerprint: undefined },
      { action: 'Opened a file for writing', executable: undefined, outcome: 'success', processId: 420, targetFingerprint: 'b'.repeat(64) },
    ]);
    assert.equal(JSON.stringify(ownerEvents.json()).includes('customer-secret.ts'), false);
    assert.equal(JSON.stringify(ownerEvents.json()).includes('private-project'), false);
    assert.equal(JSON.stringify(ownerEvents.json()).includes('argvDigest'), false);
    assert.equal(JSON.stringify(ownerEvents.json()).includes('customer-secret'), false);
    const foreignEvents = await app.inject({ method: 'GET', url: `/v1/evidence/${sessionId}/events`, headers: foreign.headers });
    assert.equal(foreignEvents.statusCode, 404);
    const closed = await receiver.inject({ method: 'POST', url: `/v1/internal/evidence/sessions/${sessionId}/close`, headers, payload: { coverageComplete: true, droppedEvents: 0 } });
    assert.equal(closed.statusCode, 200);
    assert.equal(closed.json().status, 'SEALED');
    const ownerSessions = await app.inject({ method: 'GET', url: '/v1/evidence', headers: actor.headers });
    const foreignSessions = await app.inject({ method: 'GET', url: '/v1/evidence', headers: foreign.headers });
    assert.equal(ownerSessions.json().sessions.some((item) => item.sessionId === sessionId), true);
    assert.equal(foreignSessions.json().sessions.some((item) => item.sessionId === sessionId), false);
  } finally {
    await receiver.close();
    await rm(store, { recursive: true, force: true });
    await rm(recorderStore, { recursive: true, force: true });
  }
});
