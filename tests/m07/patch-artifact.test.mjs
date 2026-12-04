import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyPatchArtifact } from '../../apps/api/src/tasks/patch.ts';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const b64 = (value) => Buffer.from(value).toString('base64');

test('M07 patch artifact binds modified, added and deleted file content to the final tree digest', () => {
  const baseFiles = [
    { path: 'README.md', sha256: sha256('before') },
    { path: 'delete.txt', sha256: sha256('old') },
    { path: 'keep.txt', sha256: sha256('keep') },
  ];
  const patchChanges = [
    { path: 'README.md', currentDigest: sha256('before'), contentBase64: b64('after') },
    { path: 'delete.txt', currentDigest: sha256('old'), contentBase64: null },
    { path: 'new.txt', currentDigest: null, contentBase64: b64('new') },
  ];
  const finalFiles = new Map([['README.md', sha256('after')], ['keep.txt', sha256('keep')], ['new.txt', sha256('new')]]);
  const artifactDigest = sha256([...finalFiles.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, digest]) => `${path}\0${digest}`).join('\n'));
  assert.equal(verifyPatchArtifact({ baseFiles, changedFiles: ['README.md', 'delete.txt', 'new.txt'], patchChanges, artifactDigest }), artifactDigest);
});

test('M07 patch artifact rejects duplicate, traversal, stale-base and unbound file data', () => {
  const baseFiles = [{ path: 'a.txt', sha256: sha256('old') }];
  const valid = { path: 'a.txt', currentDigest: sha256('old'), contentBase64: b64('new') };
  assert.throws(() => verifyPatchArtifact({ baseFiles, changedFiles: ['a.txt'], patchChanges: [valid, valid], artifactDigest: '0'.repeat(64) }), /duplicate/i);
  assert.throws(() => verifyPatchArtifact({ baseFiles, changedFiles: ['../outside'], patchChanges: [{ ...valid, path: '../outside' }], artifactDigest: '0'.repeat(64) }), /unsafe/i);
  assert.throws(() => verifyPatchArtifact({ baseFiles, changedFiles: ['a.txt'], patchChanges: [{ ...valid, currentDigest: '1'.repeat(64) }], artifactDigest: '0'.repeat(64) }), /base|conflict/i);
  assert.throws(() => verifyPatchArtifact({ baseFiles, changedFiles: ['a.txt'], patchChanges: [valid], artifactDigest: '0'.repeat(64) }), /artifact digest/i);
});
