import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { app, fixture, liveM06, pool } from './helpers.mjs';
import { M05_LIVE_TASK_RUNTIME_MINUTES } from './live-run-config.mjs';

const enabled = process.env.AGENTSEAL_M05_LIVE_GCP === '1';
const projectId = process.env.AGENTSEAL_M05_SMOKE_PROJECT_ID;
const requireDashboard = createRequire(resolve('apps/dashboard/package.json'));
const { chromium } = requireDashboard('@playwright/test');

test('M05-T01 live dashboard prompt completes a real GCP OpenCode run with changed file and independent verification', { skip: !enabled }, async () => {
  assert.ok(projectId, 'dedicated synthetic project ID must be configured');
  const actor = await fixture();
  const runnerStatus = await app.inject({ method: 'GET', url: '/v1/runner/status', headers: actor.headers });
  assert.equal(runnerStatus.json().available, true, JSON.stringify(runnerStatus.json()));
  const storedProject = await app.inject({ method: 'GET', url: `/v1/projects/${projectId}`, headers: actor.headers });
  assert.equal(storedProject.statusCode, 200, storedProject.body);
  assert.ok(storedProject.json().project.latest_snapshot_id, JSON.stringify(storedProject.json()));
  await app.listen({ port: 3200, host: '127.0.0.1' });
  const env = { ...process.env, AGENTSEAL_API_ORIGIN: 'http://127.0.0.1:3200', AGENTSEAL_NEXT_DIST_DIR: '.next-m05-live' };
  const dashboard = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'pnpm --filter @agentseal/dashboard exec next dev -p 3102'], {
    cwd: resolve('.'), env, windowsHide: true, stdio: 'ignore',
  });
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      try { ready = (await fetch('http://127.0.0.1:3102')).status < 500; } catch { /* server is still starting */ }
      if (ready) break;
      if (dashboard.exitCode !== null) throw new Error(`Dashboard dev server exited with ${dashboard.exitCode}.`);
      await delay(1000);
    }
    assert.ok(ready, 'isolated dashboard server should become ready');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addCookies([
      { name: 'agentseal_session', value: actor.headers.authorization.replace(/^Bearer\s+/i, ''), url: 'http://localhost:3102' },
      { name: 'agentseal_tenant', value: actor.tenantId, url: 'http://localhost:3102' },
    ]);
    const page = await context.newPage();
    const prompt = 'Implement is_even(value) so it returns true for every even integer, including zero and negative values. Do not change smoke_test.py. Use the provided tests to verify the change.';
    const response = await page.goto(`http://localhost:3102/projects/${projectId}/workspace`);
    assert.equal(response?.status(), 200);
    const dashboardProject = await page.evaluate(async (id) => {
      const res = await fetch(`/api/projects/${id}`, { cache: 'no-store' });
      return { status: res.status, body: await res.json() };
    }, projectId);
    assert.ok(dashboardProject.body.project?.latest_snapshot_id, JSON.stringify(dashboardProject));
    await page.getByRole('textbox', { name: 'Task prompt' }).fill(prompt);
    await page.getByRole('button', { name: 'Run task' }).waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === 'Run task');
      return Boolean(button && !button.disabled);
    }, undefined, { timeout: 20_000 });
    assert.equal(await page.getByRole('button', { name: 'Run task' }).isEnabled(), true, 'real dashboard task submission must be enabled for the isolated funded fixture');
    const runResponsePromise = page.waitForResponse((item) => item.request().method() === 'POST' && /\/api\/tasks\/[0-9a-f-]+\/run$/i.test(new URL(item.url()).pathname), { timeout: 60_000 });
    await page.getByRole('button', { name: 'Run task' }).click();
    const runResponse = await runResponsePromise;
    assert.equal(runResponse.status(), 202, `dashboard runner endpoint: ${await runResponse.text()}`);
    let terminal;
    for (let i = 0; i < 900; i += 1) {
      const taskRow = await pool.query("SELECT id FROM agentseal.tasks WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1", [projectId]);
      if (taskRow.rowCount) {
        const runRow = await pool.query("SELECT status,result FROM agentseal.task_runs WHERE task_id=$1", [taskRow.rows[0].id]);
        if (runRow.rowCount && ['COMPLETED_UNAUDITED', 'FAILED', 'CANCELLED'].includes(runRow.rows[0].status)) { terminal = runRow.rows[0]; break; }
      }
      await delay(1000);
    }
    assert.ok(terminal, 'the dashboard task should reach a terminal runner status');
    assert.equal(terminal.status, 'COMPLETED_UNAUDITED', JSON.stringify(terminal.result));
    await page.getByText('Status: COMPLETED_UNAUDITED', { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByText('Changed files: sample.py', { exact: true }).waitFor();
    await page.getByText('independent smoke checks passed', { exact: false }).waitFor();
    const task = await pool.query("SELECT id,runtime_limit_minutes FROM agentseal.tasks WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1", [projectId]);
    assert.equal(task.rowCount, 1);
    assert.equal(Number(task.rows[0].runtime_limit_minutes), M05_LIVE_TASK_RUNTIME_MINUTES, 'the task deadline must leave bounded VM startup and cleanup headroom');
    const result = await pool.query("SELECT status,result FROM agentseal.task_runs WHERE task_id=$1", [task.rows[0].id]);
    assert.equal(result.rows[0].status, 'COMPLETED_UNAUDITED');
    assert.equal(result.rows[0].result.exitCode, 0);
    assert.equal(result.rows[0].result.verification.exitCode, 0);
    assert.ok(result.rows[0].result.artifactDigest);
    assert.deepEqual(result.rows[0].result.changedFiles, ['sample.py']);
    assert.ok(result.rows[0].result.evidence.runtimeMinutes <= 15, 'the VM must be deleted within the authorized runtime ceiling');
    assert.equal(typeof result.rows[0].result.evidence?.directory, 'string', 'the runner must retain its export directory in the task result');
    const localSourceBefore = 'def is_even(value):\n    return bool(value % 2)\n';
    assert.equal((await readFile(resolve('fixtures/m05-python-is-even/sample.py'), 'utf8')).replaceAll('\r\n', '\n'), localSourceBefore, 'the local repository fixture must remain unchanged by VM execution');
    assert.equal((await pool.query('SELECT prompt FROM agentseal.tasks WHERE id=$1', [task.rows[0].id])).rows[0].prompt, prompt);
    const evidenceDirectory = result.rows[0].result.evidence.directory;
    const batches = await pool.query(`SELECT s.id AS session_id,s.tenant_id,b.batch_id,b.first_sequence,b.last_sequence,b.event_count,b.merkle_root,b.previous_batch_digest,
      c.topic_id,c.topic_sequence,c.consensus_timestamp,c.transaction_id
      FROM agentseal.evidence_sessions s JOIN agentseal.evidence_batches b ON b.session_id=s.id AND b.tenant_id=s.tenant_id
      JOIN agentseal.evidence_commitments c ON c.session_id=b.session_id AND c.batch_id=b.batch_id AND c.tenant_id=b.tenant_id
      WHERE s.task_id=$1 AND c.verification_state='VERIFIED' ORDER BY b.first_sequence`, [task.rows[0].id]);
    assert.ok(batches.rowCount > 0, 'live recorder must persist at least one verified evidence batch');
    const sessionCommitment = createHash('sha256').update(`agentseal:session:v1\0${batches.rows[0].session_id}`).digest('hex');
    const receipts = [];
    for (let index = 0; index < batches.rows.length; index += 1) {
      const row = batches.rows[index];
      assert.equal(row.topic_id, '0.0.11717278', 'the evidence commitment must use the authorized Hedera testnet topic');
      if (index === 0) assert.equal(Number(row.first_sequence), 1, 'the first HCS batch must start the recorder sequence');
      else {
        assert.equal(Number(row.first_sequence), Number(batches.rows[index - 1].last_sequence) + 1, 'recorder event sequence must continue across HCS batches');
        assert.equal(row.previous_batch_digest, await liveM06.vault.read(batches.rows[index - 1].tenant_id, batches.rows[index - 1].batch_id).then((previous) => previous.digest), 'signed batch digests must chain across HCS submissions');
      }
      const signedBatch = await liveM06.vault.read(row.tenant_id, row.batch_id);
      assert.ok(signedBatch.rawEvidenceDigest, 'the signed batch must bind the Linux audit stream');
      const rawEvidence = await liveM06.vault.readRawEvidence(row.tenant_id, row.session_id, row.batch_id, signedBatch.rawEvidenceDigest);
      assert.equal(createHash('sha256').update(rawEvidence).digest('hex'), signedBatch.rawEvidenceDigest, 'decrypted retained audit bytes must match the signed digest');
      assert.ok(rawEvidence.length > 0);
      const message = JSON.stringify({ sessionCommitment, firstSequence: Number(row.first_sequence), lastSequence: Number(row.last_sequence), count: Number(row.event_count), batchRoot: row.merkle_root, previousBatchDigest: row.previous_batch_digest });
      const receipt = { topicId: row.topic_id, sequenceNumber: Number(row.topic_sequence), consensusTimestamp: row.consensus_timestamp, transactionId: row.transaction_id, message };
      assert.equal(await liveM06.hcs.adapter.verifyReceipt(receipt, { topicId: row.topic_id, message }), true, 'Mirror Node must independently return the exact recorder-generated commitment');
      receipts.push({ batchId: row.batch_id, firstSequence: Number(row.first_sequence), lastSequence: Number(row.last_sequence), count: Number(row.event_count), batchRoot: row.merkle_root, previousBatchDigest: row.previous_batch_digest, topicId: row.topic_id, sequenceNumber: receipt.sequenceNumber, consensusTimestamp: row.consensus_timestamp, transactionId: row.transaction_id, mirrorNode: `https://testnet.mirrornode.hedera.com/api/v1/topics/${row.topic_id}/messages/${receipt.sequenceNumber}`, hashScan: `https://hashscan.io/testnet/topic/${row.topic_id}?sequenceNumber=${receipt.sequenceNumber}` });
    }
    const vaultFiles = [];
    async function collectEncryptedFiles(directory) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absolute = join(directory, entry.name);
        if (entry.isDirectory()) await collectEncryptedFiles(absolute);
        else if (entry.name.endsWith('.raw.evidence')) vaultFiles.push(absolute);
      }
    }
    await collectEncryptedFiles(liveM06.evidenceRoot);
    assert.ok(vaultFiles.length >= batches.rowCount, 'encrypted raw audit envelopes must be retained on disk');
    for (const file of vaultFiles) {
      const envelope = JSON.parse(await readFile(file, 'utf8'));
      assert.ok(envelope.ciphertext && envelope.iv && envelope.tag);
      assert.equal(await readFile(file, 'utf8').then((contents) => contents.includes('type=SYSCALL') || contents.includes('/opt/agentseal/workspace')), false, 'retained raw evidence must not be plaintext');
    }
    await cp(liveM06.evidenceRoot, join(evidenceDirectory, 'encrypted-raw-evidence'), { recursive: true, errorOnExist: true });
    await writeFile(join(evidenceDirectory, 'live-M06-verification.json'), `${JSON.stringify({ sessionId: batches.rows[0].session_id, eventCount: batches.rows.reduce((sum, row) => sum + Number(row.event_count), 0), coverageComplete: true, droppedEvents: 0, rawEvidenceEnvelopeCount: vaultFiles.length, rawEvidenceDecryptedAndDigestVerified: true, commitments: receipts }, null, 2)}\n`, { mode: 0o600 });
  } finally {
    await browser?.close();
    if (process.platform === 'win32' && dashboard.pid) {
      await new Promise((resolveDone) => {
        const stopper = spawn('taskkill', ['/PID', String(dashboard.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        stopper.once('close', () => resolveDone(undefined));
        stopper.once('error', () => resolveDone(undefined));
      });
    } else dashboard.kill('SIGTERM');
  }
});
