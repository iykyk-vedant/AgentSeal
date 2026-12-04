import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRelease } from '../../packages/policy/src/index.ts';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';
import { applyStagedRelease, stageApprovedRelease } from '../../packages/cli/src/safe-pull.ts';

const keys = generateKeyPairSync('ed25519');
const tenantId = 'f6056ae7-2531-43c8-9930-74796dc7282c';
const taskId = 'c38ed6af-6f3f-4d20-917f-7bc9cfbb62ce';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'agentseal-safe-pull-'));
  await writeFile(join(root, 'README.md'), 'before\n');
  const snapshot = await buildSnapshot(root);
  const fileMap = new Map(snapshot.manifest.files.map((file) => [file.path, file.sha256]));
  fileMap.set('README.md', sha256('after\n'));
  fileMap.set('src/new.ts', sha256('export const value = 1;\n'));
  const artifactDigest = sha256([...fileMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, digest]) => `${path}\0${digest}`).join('\n'));
  const release = createRelease({ tenantId, taskId, baseDigest: snapshot.digest, patchDigest: artifactDigest, reportDigest: 'a'.repeat(64), policyVersion: 'test-policy', signingKey: keys.privateKey });
  const changes = [
    { path: 'README.md', currentDigest: sha256('before\n'), contentBase64: Buffer.from('after\n').toString('base64') },
    { path: 'src/new.ts', currentDigest: null, contentBase64: Buffer.from('export const value = 1;\n').toString('base64') },
  ];
  const stagingRoot = join(root, '..', `agentseal-staged-${taskId}`);
  return { root, stagingRoot, snapshot, release, changes, async cleanup() { await rm(root, { recursive: true, force: true }); await rm(stagingRoot, { recursive: true, force: true }); } };
}

test('M07-T08/T10 verifies approved signature, stages without modifying source, then applies exact patch', async () => {
  const f = await fixture();
  try {
    const staged = await stageApprovedRelease({ root: f.root, stagingRoot: f.stagingRoot, tenantId, release: f.release, changes: f.changes, publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
    assert.equal(staged.taskId, taskId);
    assert.equal(await readFile(join(f.root, 'README.md'), 'utf8'), 'before\n');
    await applyStagedRelease({ root: f.root, stagingRoot: f.stagingRoot, taskId, tenantId, publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
    assert.equal(await readFile(join(f.root, 'README.md'), 'utf8'), 'after\n');
    assert.equal(await readFile(join(f.root, 'src/new.ts'), 'utf8'), 'export const value = 1;\n');
  } finally { await f.cleanup(); }
});

test('M07-T09 rejects tampered signature, wrong tenant, changed base and local conflict before writes', async () => {
  const f = await fixture();
  try {
    const options = { root: f.root, stagingRoot: f.stagingRoot, tenantId, release: f.release, changes: f.changes, publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
    await assert.rejects(stageApprovedRelease({ ...options, release: { ...f.release, patchDigest: 'b'.repeat(64) } }), /signature/i);
    await assert.rejects(stageApprovedRelease({ ...options, tenantId: '00000000-0000-4000-8000-000000000000' }), /tenant/i);
    await stageApprovedRelease(options);
    await writeFile(join(f.root, 'README.md'), 'concurrent local edit\n');
    await assert.rejects(applyStagedRelease({ root: f.root, stagingRoot: f.stagingRoot, taskId, tenantId, publicKeyPem: options.publicKeyPem }), /changed|conflict|base/i);
    assert.equal(await readFile(join(f.root, 'README.md'), 'utf8'), 'concurrent local edit\n');
    await writeFile(join(f.root, 'README.md'), 'before\n');
    await assert.rejects(applyStagedRelease({ root: f.root, stagingRoot: f.stagingRoot, taskId, tenantId: '00000000-0000-4000-8000-000000000000', publicKeyPem: options.publicKeyPem }), /tenant/i);
  } finally { await f.cleanup(); }
});

test('M07-T08 rejects path traversal and symlink targets without writing outside the project', async () => {
  const f = await fixture();
  const outside = join(f.root, '..', `outside-${taskId}.txt`);
  try {
    const traversal = [{ path: '../outside.txt', currentDigest: null, contentBase64: Buffer.from('bad').toString('base64') }];
    await assert.rejects(stageApprovedRelease({ root: f.root, stagingRoot: f.stagingRoot, tenantId, release: f.release, changes: traversal, publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }), /unsafe/i);
    await assert.rejects(readFile(outside));
  } finally { await f.cleanup(); }
});

test('M07-T09 refuses a project symlink that escapes the selected root', async (t) => {
  const f = await fixture();
  const outsideRoot = await mkdtemp(join(tmpdir(), 'agentseal-outside-'));
  try {
    try { await symlink(outsideRoot, join(f.root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('This host does not allow test symlink creation.'); return; }
      throw error;
    }
    await assert.rejects(buildSnapshot(f.root), /symlink escapes/i);
  } finally { await f.cleanup(); await rm(outsideRoot, { recursive: true, force: true }); }
});

test('M07-T10 applies a signed deletion without changing unrelated files', async () => {
  const f = await fixture();
  try {
    const oldContent = 'remove this file\n';
    await writeFile(join(f.root, 'remove.txt'), oldContent);
    const snapshot = await buildSnapshot(f.root);
    const files = new Map(snapshot.manifest.files.map((file) => [file.path, file.sha256]));
    files.delete('remove.txt');
    files.set('README.md', sha256('after\n'));
    const patchDigest = sha256([...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, digest]) => `${path}\0${digest}`).join('\n'));
    const release = createRelease({ tenantId, taskId, baseDigest: snapshot.digest, patchDigest, reportDigest: 'c'.repeat(64), policyVersion: 'test-policy', signingKey: keys.privateKey });
    const changes = [
      { path: 'README.md', currentDigest: sha256('before\n'), contentBase64: Buffer.from('after\n').toString('base64') },
      { path: 'remove.txt', currentDigest: sha256(oldContent), contentBase64: null },
    ];
    const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    await stageApprovedRelease({ root: f.root, stagingRoot: f.stagingRoot, tenantId, release, changes, publicKeyPem });
    await applyStagedRelease({ root: f.root, stagingRoot: f.stagingRoot, taskId, tenantId, publicKeyPem });
    assert.equal(await readFile(join(f.root, 'README.md'), 'utf8'), 'after\n');
    await assert.rejects(readFile(join(f.root, 'remove.txt')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});
