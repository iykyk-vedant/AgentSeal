import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createEncryptedSnapshotStorage } from '../../apps/api/src/projects/snapshot-storage.ts';

test('M03-T05 snapshot bytes are encrypted at rest and authenticated on read', async () => {
  const directory=await mkdtemp(join(tmpdir(),'agentseal-snapshot-store-'));
  const id=randomUUID(); const plaintext=Buffer.from('private repository file contents');
  try {
    const storage=createEncryptedSnapshotStorage({directory,key:randomBytes(32)});
    const saved=await storage.write(id,plaintext);
    const ciphertext=await readFile(join(directory,saved.location));
    assert.notDeepEqual(ciphertext,plaintext);
    assert.equal(ciphertext.subarray(0,5).toString(),'ASNP1');
    assert.deepEqual((await storage.read(id,saved.location)).plaintext,plaintext);
    const modified=Buffer.from(ciphertext); modified[modified.length-1]^=0x01;
    await import('node:fs/promises').then(({writeFile})=>writeFile(join(directory,saved.location),modified));
    await assert.rejects(()=>storage.read(id,saved.location));
  } finally { await rm(directory,{recursive:true,force:true}); }
});
