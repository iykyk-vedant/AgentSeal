import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { apiOrigin, app, fixture, pool } from './helpers.mjs';

test('M03-T05/T07 real CLI logs in, connects, pushes and reports a snapshot without changing local files', async () => {
  const actor=await fixture();
  const projectResponse=await app.inject({method:'POST',url:'/v1/projects',headers:actor.headers,payload:{name:'cli-e2e-project'}});
  assert.equal(projectResponse.statusCode,201,projectResponse.body);
  assert.equal((await fetch(`${apiOrigin()}/health`)).status,200,'loopback API must be reachable before starting the CLI process');
  const projectId=projectResponse.json().project.id;
  const root=await mkdtemp(join(tmpdir(),'agentseal-m03-cli-'));
  const config=await mkdtemp(join(tmpdir(),'agentseal-m03-config-'));
  const source=join(root,'src','greeting.ts');
  try {
    await import('node:fs/promises').then(({mkdir})=>mkdir(join(root,'src')));
    await writeFile(source,'export const greeting = "hello";\n');
    await writeFile(join(root,'.env'),'FAKE_SECRET=must-not-leave-this-machine');
    const initialHash=createHash('sha256').update(await readFile(source)).digest('hex');
    const env={...process.env,AGENTSEAL_HOME:config,AGENTSEAL_API_URL:apiOrigin()};
    const cliEntry=resolve('packages/cli/src/index.ts');
    const run=(args,input='',options={})=>new Promise((resolveResult)=>{
      const child=spawn(process.execPath,['--import','tsx',cliEntry,...args],{cwd:options.cwd??resolve('.'),env:{...env,...options.env},stdio:['pipe','pipe','pipe']});
      let stdout=''; let stderr=''; let timedOut=false;
      child.stdout.setEncoding('utf8').on('data',(chunk)=>{stdout+=chunk;});
      child.stderr.setEncoding('utf8').on('data',(chunk)=>{stderr+=chunk;});
      const timer=setTimeout(()=>{timedOut=true;child.kill();},30000);
      child.on('error',(error)=>{clearTimeout(timer);resolveResult({status:null,stdout,stderr:stderr+error.message});});
      child.on('close',(status)=>{clearTimeout(timer);resolveResult({status:timedOut?124:status,stdout,stderr});});
      child.stdin.end(input);
    });
    const login=await run(['login','--api-url',apiOrigin(),'--tenant-id',actor.tenantId],`${actor.email}\n${actor.password}\n`);
    assert.equal(login.status,0,login.stdout+'\n'+login.stderr);
    assert.match(login.stdout+'\n'+login.stderr,/Signed in/i);
    const cliPkgCwd=resolve('packages/cli');
    const connectViaPnpm=await run(['connect','--project',projectId,'--path','.'],'',{cwd:cliPkgCwd,env:{npm_package_name:'@agentseal/cli',INIT_CWD:root}});
    assert.equal(connectViaPnpm.status,0,connectViaPnpm.stdout+'\n'+connectViaPnpm.stderr);
    assert.match(connectViaPnpm.stdout,new RegExp(`Local directory: ${root.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}`));
    const connect=await run(['connect','--project',projectId,'--path',root]);
    assert.equal(connect.status,0,connect.stdout+'\n'+connect.stderr);
    assert.match(connect.stdout,/Project connected/i);
    const push=await run(['push']);
    assert.equal(push.status,0,push.stdout+'\n'+push.stderr);
    assert.match(push.stdout,/Snapshot uploaded/i);
    assert.match(push.stdout,/excluded 1/i);
    const status=await run(['status']);
    assert.equal(status.status,0,status.stdout+'\n'+status.stderr);
    assert.match(status.stdout,/snapshot/i);
    assert.equal(createHash('sha256').update(await readFile(source)).digest('hex'),initialHash);
    assert.equal((await readFile(join(root,'.env'),'utf8')),'FAKE_SECRET=must-not-leave-this-machine');
    const snapshots=await pool.query('SELECT manifest FROM agentseal.snapshots WHERE project_id=$1',[projectId]);
    assert.equal(snapshots.rowCount,1);
    assert.deepEqual(snapshots.rows[0].manifest.files.map((file)=>file.path),['src/greeting.ts']);
  } finally {
    await rm(config,{recursive:true,force:true});
    await rm(root,{recursive:true,force:true});
  }
});
