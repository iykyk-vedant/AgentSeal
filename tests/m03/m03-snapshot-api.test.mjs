import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSnapshot } from '../../packages/cli/src/snapshot.ts';
import { app, connectProject, fixture, pool, storageDirectory } from './helpers.mjs';

async function upload(project, snapshot) {
  return app.inject({ method:'POST', url:`/v1/projects/${project.projectId}/snapshots`, headers:project.syncHeaders, payload:snapshot });
}

test('M03-T03 API rejects traversal paths in a snapshot manifest', async () => {
  const actor=await fixture(); const project=await connectProject(actor);
  const response=await upload(project,{manifest:{version:1,files:[{path:'../outside.txt',size:0,sha256:'0'.repeat(64)}],exclusions:[],excludedPatterns:[]},files:[{path:'../outside.txt',contentBase64:''}],digest:'0'.repeat(64)});
  assert.equal(response.statusCode,400,response.body);
});

test('M03-T04 API rejects a snapshot whose digest does not match its manifest', async () => {
  const actor=await fixture(); const project=await connectProject(actor);
  const root=await mkdtemp(join(tmpdir(),'agentseal-m03-digest-'));
  try {
    await writeFile(join(root,'readme.md'),'safe snapshot');
    const snapshot=await buildSnapshot(root); snapshot.digest='0'.repeat(64);
    const response=await upload(project,snapshot);
    assert.equal(response.statusCode,400,response.body);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('M03-T05 uploads and downloads an immutable snapshot with verified manifest and bytes', async () => {
  const actor=await fixture(); const project=await connectProject(actor);
  const root=await mkdtemp(join(tmpdir(),'agentseal-m03-roundtrip-'));
  try {
    await writeFile(join(root,'README.md'),'before');
    await writeFile(join(root,'src.ts'),'export const x = 1;');
    const snapshot=await buildSnapshot(root);
    const before=[await readFile(join(root,'README.md')),await readFile(join(root,'src.ts'))];
    const uploaded=await upload(project,snapshot);
    assert.equal(uploaded.statusCode,201,uploaded.body);
    const id=uploaded.json().snapshot.id;
    const downloaded=await app.inject({method:'GET',url:`/v1/projects/${project.projectId}/snapshots/${id}`,headers:project.syncHeaders});
    assert.equal(downloaded.statusCode,200,downloaded.body);
    assert.equal(downloaded.json().snapshot.digest,snapshot.digest);
    assert.deepEqual(downloaded.json().snapshot.manifest,snapshot.manifest);
    assert.deepEqual(downloaded.json().snapshot.files,snapshot.files);
    const repeated=await upload(project,snapshot);
    assert.equal(repeated.statusCode,200,repeated.body);
    assert.equal(repeated.json().duplicate,true);
    const projectList=await app.inject({method:'GET',url:'/v1/projects',headers:actor.headers});
    assert.equal(projectList.statusCode,200,projectList.body);
    const listed=projectList.json().projects.find((item)=>item.id===project.projectId);
    assert.equal(listed.latest_snapshot_digest,snapshot.digest);
    assert.equal(listed.cli_paired,true);
    const stored=await pool.query('SELECT encrypted_path FROM agentseal.snapshots WHERE id=$1',[id]);
    const encrypted=await readFile(join(storageDirectory,stored.rows[0].encrypted_path));
    assert.equal(encrypted.subarray(0,5).toString(),'ASNP1');
    assert.equal(encrypted.includes(Buffer.from('export const x = 1;')),false);
    assert.deepEqual(await readFile(join(root,'README.md')),before[0]);
    assert.deepEqual(await readFile(join(root,'src.ts')),before[1]);
    await assert.rejects(() => pool.query('UPDATE agentseal.snapshots SET digest=$1 WHERE id=$2',[ 'f'.repeat(64),id ]), /snapshots are immutable/);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('M03-T06 project-scoped token cannot read another tenant project snapshot', async () => {
  const actor=await fixture(); const other=await fixture();
  const ownProject=await connectProject(actor,'own'); const otherProject=await connectProject(other,'foreign');
  const response=await app.inject({method:'GET',url:`/v1/projects/${otherProject.projectId}/snapshots/00000000-0000-4000-8000-000000000001`,headers:ownProject.syncHeaders});
  assert.equal(response.statusCode,401,response.body);
});
