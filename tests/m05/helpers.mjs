import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { migrate } from '../../apps/api/src/migrate.ts';
import { createSessionToken, hashPassword, hashSessionToken } from '../../apps/api/src/auth/service.ts';
import { createEncryptedSnapshotStorage } from '../../apps/api/src/projects/snapshot-storage.ts';
import { EncryptedEvidenceVault } from '../../services/recorder/dist/index.js';
import { createHieroHcsAdapterFromEnvironment } from '../../services/recorder/dist/hedera.js';
import { M05_LIVE_COST_CAP_USD, M05_LIVE_TASK_RUNTIME_MINUTES, M05_LIVE_VM_RUNTIME_MINUTES } from './live-run-config.mjs';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m05_test';
const parsed = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) || parsed.pathname !== '/agentseal_m05_test') {
  throw new Error('M05 tests require the dedicated loopback agentseal_m05_test database.');
}

export const pool = new Pool({ connectionString: databaseUrl });
export const storageDirectory = await mkdtemp(join(tmpdir(), 'agentseal-m05-store-'));
const snapshotStorage = createEncryptedSnapshotStorage({ directory: storageDirectory, key: randomBytes(32) });
export const releaseSigningKeys = generateKeyPairSync('ed25519');
export const runnerState = { available: true, hold: false, release: undefined, calls: [], taskAtStart: undefined };
const fixtureRunner = {
  async status() {
    return { available: runnerState.available, recorderReady: false, mode: 'test-fixture', agent: { name: 'OpenCode', version: '2.4.3' }, reason: runnerState.available ? undefined : 'The isolated task runner is offline.' };
  },
  async run(input) {
    runnerState.calls.push(input);
    runnerState.taskAtStart = await pool.query('SELECT prompt,prompt_sha256,state FROM agentseal.tasks WHERE id=$1', [input.taskId]);
    await input.emit('agent_output', { text: 'Fixture agent wrote sample.py.' });
    if (runnerState.hold) await new Promise((resolve) => { runnerState.release = resolve; });
    const sampleBefore = input.snapshot.manifest.files.find((file) => file.path === 'sample.py');
    const sampleContent = Buffer.from('def is_even(value):\n    return value % 2 == 0\n');
    const patchChanges = [{ path: 'sample.py', currentDigest: sampleBefore.sha256, contentBase64: sampleContent.toString('base64') }];
    const finalHashes = new Map(input.snapshot.manifest.files.map((file) => [file.path, file.sha256]));
    finalHashes.set('sample.py', createHash('sha256').update(sampleContent).digest('hex'));
    const artifactDigest = createHash('sha256').update([...finalHashes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, hash]) => `${path}\0${hash}`).join('\n')).digest('hex');
    return {
      exitCode: 0,
      agent: { name: 'OpenCode', version: '2.4.3', model: 'fixture-only' },
      summary: 'Fixture run completed; awaiting recorder and independent audit milestones.',
      output: 'Fixture agent wrote sample.py.\nIndependent sample check passed.\n',
      changedFiles: ['sample.py'],
      artifactDigest,
      patchChanges,
      verification: { command: 'python3 smoke_test.py', exitCode: 0, output: 'independent smoke checks passed\n' },
    };
  },
  async cancel() { return true; },
};

const liveGcp = process.env.AGENTSEAL_M05_LIVE_GCP === '1';
const liveProjectId = process.env.AGENTSEAL_M05_SMOKE_PROJECT_ID;
if (liveGcp && !liveProjectId) throw new Error('Live GCP smoke requires a dedicated synthetic project ID.');
if (liveGcp && (process.env.HEDERA_NETWORK !== 'testnet' || process.env.HEDERA_EVIDENCE_TOPIC_ID !== '0.0.11717278')) throw new Error('Live M06 verification is restricted to the authorized Hedera Testnet topic 0.0.11717278.');
const liveEvidenceRoot = liveGcp ? join(fileURLToPath(new URL('../../.agentseal/evidence/M05/live-run', import.meta.url)), `raw-retention-${liveProjectId}`) : undefined;
const liveRecorderVault = liveEvidenceRoot ? new EncryptedEvidenceVault(liveEvidenceRoot, randomBytes(32)) : undefined;
const liveIngestToken = liveGcp ? randomBytes(32).toString('base64url') : undefined;
const liveHcsRuntime = liveGcp ? createHieroHcsAdapterFromEnvironment() : undefined;
const taskRunner = liveGcp
  ? (await import('../../apps/api/src/tasks/gcp-runner.ts')).createGcpTaskRunner({
    projectId: 'basebugbunty', zone: 'us-central1-a', maximumRuntimeMinutes: M05_LIVE_VM_RUNTIME_MINUTES, maximumCostUsd: M05_LIVE_COST_CAP_USD,
    evidenceDirectory: fileURLToPath(new URL('../../.agentseal/evidence/M05/live-run', import.meta.url)),
    smokeProjectIds: [liveProjectId],
    verifierPath: fileURLToPath(new URL('../../fixtures/m05-python-is-even/smoke_test.py', import.meta.url)),
    recorderReady: true, recorderVault: liveRecorderVault,
  })
  : fixtureRunner;

export const app = createApp({ pool, snapshotStorage, taskRunner, allowUnrecordedExecution: !liveGcp, releaseSigningKey: releaseSigningKeys.privateKey,
  ...(liveRecorderVault ? { evidenceVault: liveRecorderVault } : {}), ...(liveIngestToken ? { recorderIngestToken: liveIngestToken } : {}),
  ...(liveHcsRuntime ? { hcsAdapter: liveHcsRuntime.adapter, hcsTopicId: process.env.HEDERA_EVIDENCE_TOPIC_ID } : {}),
});

before(async () => {
  await migrate(pool);
  if (liveGcp) await pool.query('ALTER TABLE agentseal.tasks ALTER COLUMN runtime_limit_minutes SET DEFAULT ' + M05_LIVE_TASK_RUNTIME_MINUTES);
  await app.ready();
});
after(async () => {
  await app.close();
  if (liveGcp) await pool.query('ALTER TABLE agentseal.tasks ALTER COLUMN runtime_limit_minutes SET DEFAULT 75');
  liveHcsRuntime?.close(); await pool.end(); await rm(storageDirectory, { recursive: true, force: true });
});

export const liveM06 = liveGcp ? { evidenceRoot: liveEvidenceRoot, vault: liveRecorderVault, hcs: liveHcsRuntime } : undefined;

export async function fixture({ snapshot = true, role = 'owner' } = {}) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const session = createSessionToken();
  const projectId = liveGcp ? liveProjectId : randomUUID();
  const email = `${tenantId}@example.test`;
  await pool.query('INSERT INTO agentseal.tenants(id,name) VALUES($1,$2)', [tenantId, `m05-${tenantId}`]);
  await pool.query('INSERT INTO agentseal.users(id,email,password_hash) VALUES($1,$2,$3)', [userId, email, await hashPassword(`m05-${randomUUID()}`)]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2)', [tenantId, userId]);
  await pool.query('INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role]);
  await pool.query("INSERT INTO agentseal.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSessionToken(session), userId]);
  await pool.query('INSERT INTO agentseal.projects(id,tenant_id,name,created_by) VALUES($1,$2,$3,$4)', [projectId, tenantId, 'M05 synthetic fixture', userId]);
  const depositId = randomUUID();
  await pool.query("INSERT INTO agentseal.credit_deposits(id,tenant_id,network,asset,transaction_id,recipient,amount_cents,verified_at) VALUES($1,$2,'fixture','USD',$3,'fixture',1000,now())", [depositId, tenantId, `m05-fixture-${depositId}`]);
  await pool.query("INSERT INTO agentseal.credit_ledger_entries(id,tenant_id,entry_type,amount_cents,deposit_id) VALUES($1,$2,'DEPOSIT',1000,$3)", [randomUUID(), tenantId, depositId]);
  const actor = { tenantId, userId, projectId, headers: { authorization: `Bearer ${session}`, 'x-tenant-id': tenantId } };

  if (snapshot) {
    const pairing = await app.inject({ method: 'POST', url: `/v1/projects/${projectId}/pairings`, headers: actor.headers, payload: {} });
    const claim = await app.inject({ method: 'POST', url: '/v1/project-pairings/claim', payload: { token: pairing.json().token } });
    const syncHeaders = { authorization: `Bearer ${claim.json().syncToken}` };
    const root = await mkdtemp(join(tmpdir(), 'agentseal-m05-project-'));
    try {
      await writeFile(join(root, 'sample.py'), 'def is_even(value):\n    return bool(value % 2)\n');
      await writeFile(join(root, 'smoke_test.py'), 'assert True\n');
      const built = await buildSnapshot(root);
      const upload = await app.inject({ method: 'POST', url: `/v1/projects/${projectId}/snapshots`, headers: syncHeaders, payload: built });
      if (upload.statusCode !== 201) throw new Error(`M05 test fixture snapshot upload failed: ${upload.statusCode}`);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
  return actor;
}

export async function createTask(actor, prompt = 'Change the fixture and run the trusted smoke test.') {
  return app.inject({
    method: 'POST', url: `/v1/projects/${actor.projectId}/tasks`,
    headers: { ...actor.headers, 'idempotency-key': randomUUID() },
    payload: { prompt },
  });
}

export async function waitForRun(taskId) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await pool.query('SELECT status,result FROM agentseal.task_runs WHERE task_id=$1', [taskId]);
    if (result.rows.length && ['COMPLETED_UNAUDITED', 'FAILED', 'CANCELLED'].includes(result.rows[0].status)) return result.rows[0];
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('M05 task run did not reach a terminal runner state.');
}
