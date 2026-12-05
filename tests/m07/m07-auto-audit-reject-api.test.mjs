import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { createEncryptedSnapshotStorage } from '../../apps/api/src/projects/snapshot-storage.ts';
import { createRecorder, EncryptedEvidenceVault } from '../../services/recorder/src/index.ts';
import { createTask, fixture, pool } from '../m05/helpers.mjs';

test('M07 auto-audit feeds frozen diff and verification to observer, transitions FROZEN->REVIEW_REQUIRED, settles credits, and supports reject/discard', async () => {
  const actor = await fixture({ snapshot: false, role: 'owner' });
  const developer = await fixture({ snapshot: false, role: 'developer', tenantId: actor.tenantId });
  const foreign = await fixture({ snapshot: false, role: 'owner' });

  const storeDir = await mkdtemp(join(tmpdir(), 'agentseal-m07-auto-'));
  const snapshotDir = join(storeDir, 'snapshots');
  const evidenceDir = join(storeDir, 'evidence');
  const recorderDir = join(storeDir, 'recorder');
  const snapshotStorage = createEncryptedSnapshotStorage({ directory: snapshotDir, key: randomBytes(32) });
  const evidenceVault = new EncryptedEvidenceVault(evidenceDir, Buffer.alloc(32, 7));
  const recorderVault = new EncryptedEvidenceVault(recorderDir, Buffer.alloc(32, 8));
  const recorderIngestToken = randomBytes(32).toString('base64url');
  const auditIngestToken = randomBytes(32).toString('base64url');
  const releaseKeys = generateKeyPairSync('ed25519');
  const hcsAdapter = {
    async submit(topicId, message) {
      return { topicId, sequenceNumber: 1, consensusTimestamp: '1764000000.000000001', message, transactionId: '0.0.800@1764000000.000000000' };
    },
    async verifyReceipt(receipt, expected) {
      return receipt.topicId === expected.topicId && receipt.message === expected.message;
    },
  };

  let observedInput = null;
  const auditObserver = {
    async review(input) {
      observedInput = input;
      return {
        findings: [{ severity: 'LOW', title: 'Observer reviewed the frozen diff and verification output.', evidenceIds: [input.evidenceIds[0]] }],
      };
    },
  };

  const recordedRunner = {
    async status() {
      return { available: true, recorderReady: true, mode: 'test-recorded', agent: { name: 'OpenCode', version: '2.4.3' } };
    },
    async run(input) {
      const signing = generateKeyPairSync('ed25519');
      const sessionId = randomUUID();
      await input.recorder.registerSession({
        id: sessionId,
        tenantId: input.tenantId,
        taskId: input.taskId,
        publicKeyPem: signing.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      });
      const rec = createRecorder({ tenantId: input.tenantId, sessionId, signingPrivateKey: signing.privateKey, vault: recorderVault });
      await rec.record({ kind: 'process.exec', pid: 500, cgroup: '/sys/fs/cgroup/agentseal/task-m07', executable: '/usr/bin/python3', argvDigest: 'a'.repeat(64) });
      const rawAudit = 'type=SYSCALL msg=audit(1764000000.001:99): pid=500\n';
      const batch = await rec.flush({ rawEvidenceDigest: createHash('sha256').update(rawAudit).digest('hex') });
      await input.recorder.ingestBatch(sessionId, batch, rawAudit);
      await input.recorder.closeSession(sessionId, { coverageComplete: true, droppedEvents: 0 });
      await input.recorder.submitCommitment(sessionId, batch.id);

      const sampleBefore = input.snapshot.manifest.files.find((file) => file.path === 'sample.py');
      const updatedCode = Buffer.from('def is_even(value):\n    return value % 2 == 0\n');
      const patchChanges = [{ path: 'sample.py', currentDigest: sampleBefore.sha256, contentBase64: updatedCode.toString('base64') }];
      const finalHashes = new Map(input.snapshot.manifest.files.map((file) => [file.path, file.sha256]));
      finalHashes.set('sample.py', createHash('sha256').update(updatedCode).digest('hex'));
      const artifactDigest = createHash('sha256').update([...finalHashes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, h]) => `${p}\0${h}`).join('\n')).digest('hex');
      return {
        exitCode: 0,
        agent: { name: 'OpenCode', version: '2.4.3', model: 'gemini-fixture' },
        summary: 'Implemented is_even safely.',
        output: 'Edited sample.py',
        changedFiles: ['sample.py'],
        artifactDigest,
        patchChanges,
        verification: { command: 'python3 smoke_test.py', exitCode: 0, output: 'ALL_TESTS_PASSED_MARKER\n' },
      };
    },
    async cancel() { return true; },
  };

  const fullApp = createApp({
    pool,
    snapshotStorage,
    evidenceVault,
    releaseSigningKey: releaseKeys.privateKey,
    taskRunner: recordedRunner,
    recorderIngestToken,
    hcsAdapter,
    hcsTopicId: '0.0.123456',
    auditIngestToken,
    auditObserver,
    autoAudit: true,
  });

  try {
    await fullApp.ready();
    // Upload snapshot to the test app's storage for actor's project
    const projectsRes = await fullApp.inject({ method: 'GET', url: '/v1/projects', headers: actor.headers });
    const projectId = projectsRes.json().projects[0].id;
    const pairing = await fullApp.inject({ method: 'POST', url: `/v1/projects/${projectId}/pairings`, headers: actor.headers, payload: {} });
    const claimed = await fullApp.inject({ method: 'POST', url: '/v1/project-pairings/claim', payload: { token: pairing.json().token } });
    const snapRoot = join(storeDir, 'project-src');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(snapRoot, { recursive: true }));
    await writeFile(join(snapRoot, 'sample.py'), 'def is_even(value):\n    raise NotImplementedError()\n');
    const snapshotPayload = await buildSnapshot(snapRoot);
    const snapRes = await fullApp.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/snapshots`,
      headers: { authorization: `Bearer ${claimed.json().syncToken}` },
      payload: snapshotPayload,
    });
    assert.equal(snapRes.statusCode, 201, snapRes.body);

    const created = await fullApp.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/tasks`,
      headers: { ...actor.headers, 'idempotency-key': randomUUID() },
      payload: { prompt: 'Implement is_even cleanly.' },
    });
    assert.equal(created.statusCode, 201, created.body);
    const taskId = created.json().task.id;

    const started = await fullApp.inject({ method: 'POST', url: `/v1/tasks/${taskId}/run`, headers: actor.headers, payload: {} });
    assert.equal(started.statusCode, 202, started.body);

    // Wait for auto-audit + REVIEW_REQUIRED transition
    let taskState = 'RUNNING';
    for (let i = 0; i < 60; i += 1) {
      const r = await fullApp.inject({ method: 'GET', url: `/v1/tasks/${taskId}`, headers: actor.headers });
      taskState = r.json().task.state;
      if (['REVIEW_REQUIRED', 'FAILED', 'CANCELLED'].includes(taskState)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(taskState, 'REVIEW_REQUIRED', 'auto-audit must advance completed task from FROZEN to REVIEW_REQUIRED');

    assert.ok(observedInput, 'auditObserver must be invoked automatically after FROZEN');
    assert.match(observedInput.untrustedContent, /return value % 2 == 0/, 'observer must inspect frozen diff content rather than only summary text');
    assert.match(observedInput.untrustedContent, /ALL_TESTS_PASSED_MARKER/, 'observer must inspect independent verification output');

    const auditRes = await fullApp.inject({ method: 'GET', url: `/v1/tasks/${taskId}/audit`, headers: actor.headers });
    assert.equal(auditRes.statusCode, 200, auditRes.body);
    assert.equal(auditRes.json().audit.status, 'READY');
    assert.equal(auditRes.json().audit.commitmentState, 'VERIFIED');
    assert.equal(auditRes.json().audit.evidenceComplete, true);

    // The audit route publishes REVIEW_REQUIRED before the auto-audit callback
    // settles the reservation. Wait for both asynchronous effects before asserting.
    let reservation;
    for (let i = 0; i < 60; i += 1) {
      reservation = (await pool.query('SELECT status, outcome, audit_performed FROM agentseal.credit_reservations WHERE task_id=$1', [taskId])).rows[0];
      if (reservation?.status === 'SETTLED') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(reservation.status, 'SETTLED', 'credit reservation must settle after automatic audit');
    assert.equal(reservation.outcome, 'COMPLETED');
    assert.equal(reservation.audit_performed, true);

    // Developer cannot reject; foreign tenant gets 404
    const devReject = await fullApp.inject({ method: 'POST', url: `/v1/tasks/${taskId}/reject`, headers: developer.headers, payload: { reason: 'Not allowed' } });
    assert.equal(devReject.statusCode, 403);
    const foreignReject = await fullApp.inject({ method: 'POST', url: `/v1/tasks/${taskId}/reject`, headers: foreign.headers, payload: { reason: 'Foreign' } });
    assert.equal(foreignReject.statusCode, 404);

    // Owner rejects/discards the audited changes
    const rejected = await fullApp.inject({ method: 'POST', url: `/v1/tasks/${taskId}/reject`, headers: actor.headers, payload: { reason: 'Discard fixture change' } });
    assert.equal(rejected.statusCode, 200, rejected.body);
    assert.equal(rejected.json().task.state, 'REJECTED');

    // Rejected task cannot be approved or pulled; next task in project is allowed
    const approveAfterReject = await fullApp.inject({
      method: 'POST',
      url: `/v1/tasks/${taskId}/approve`,
      headers: actor.headers,
      payload: { reportDigest: auditRes.json().audit.reportDigest, patchDigest: auditRes.json().audit.patchDigest, acknowledged: true },
    });
    assert.equal(approveAfterReject.statusCode, 409);

    const releaseAfterReject = await fullApp.inject({ method: 'GET', url: `/v1/tasks/${taskId}/release`, headers: actor.headers });
    assert.equal(releaseAfterReject.statusCode, 409);
    assert.equal(releaseAfterReject.json().error.code, 'release_not_approved');

    const followUp = await fullApp.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/tasks`,
      headers: { ...actor.headers, 'idempotency-key': randomUUID() },
      payload: { prompt: 'Proceed after discarding rejected changes.' },
    });
    assert.equal(followUp.statusCode, 201, followUp.body);
  } finally {
    await fullApp.close();
    await rm(storeDir, { recursive: true, force: true });
  }
});
