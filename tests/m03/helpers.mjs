import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Pool } from 'pg';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { migrate } from '../../apps/api/src/migrate.ts';
import { createSessionToken, hashSessionToken } from '../../apps/api/src/auth/service.ts';
import { hashPassword } from '../../apps/api/src/auth/service.ts';
import { createEncryptedSnapshotStorage } from '../../apps/api/src/projects/snapshot-storage.ts';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';
const parsed = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) throw new Error('M03 API integration tests require loopback PostgreSQL.');
export const pool = new Pool({ connectionString: databaseUrl });
export const storageDirectory = await mkdtemp(join(tmpdir(), 'agentseal-m03-api-store-'));
export const snapshotStorage = createEncryptedSnapshotStorage({ directory: storageDirectory, key: randomBytes(32) });
export const app = createApp({ pool, snapshotStorage });

before(async () => { await migrate(pool); await app.listen({ port: 0, host: '127.0.0.1' }); });
after(async () => {
  await app.close();
  await pool.end();
  await rm(storageDirectory, { recursive: true, force: true });
});

export async function fixture(role = 'owner') {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const session = createSessionToken();
  const tokenHash = hashSessionToken(session);
  await pool.query('INSERT INTO agentseal.tenants(id,name) VALUES($1,$2)', [tenantId, `m03-${tenantId}`]);
  const email = `${tenantId}@example.test`;
  const password = `m03-test-${randomUUID()}`;
  await pool.query('INSERT INTO agentseal.users(id,email,password_hash) VALUES($1,$2,$3)', [userId, email, await hashPassword(password)]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2)', [tenantId,userId]);
  await pool.query('INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId,userId,role]);
  await pool.query("INSERT INTO agentseal.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [tokenHash,userId]);
  const headers={ authorization:`Bearer ${session}`, 'x-tenant-id':tenantId };
  return { tenantId,userId,email,password,headers };
}

export function apiOrigin() {
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('M03 API test server is not listening on TCP.');
  return `http://127.0.0.1:${address.port}`;
}

export async function connectProject(actor, name='m03-project') {
  const projectResponse=await app.inject({method:'POST',url:'/v1/projects',headers:actor.headers,payload:{name}});
  if(projectResponse.statusCode!==201) throw new Error(`project creation failed: ${projectResponse.statusCode} ${projectResponse.body}`);
  const projectId=projectResponse.json().project.id;
  const pairResponse=await app.inject({method:'POST',url:`/v1/projects/${projectId}/pairings`,headers:actor.headers,payload:{}});
  if(pairResponse.statusCode!==201) throw new Error(`pairing failed: ${pairResponse.statusCode} ${pairResponse.body}`);
  const claimResponse=await app.inject({method:'POST',url:'/v1/project-pairings/claim',payload:{token:pairResponse.json().token}});
  if(claimResponse.statusCode!==200) throw new Error(`pairing claim failed: ${claimResponse.statusCode} ${claimResponse.body}`);
  return { projectId, syncToken:claimResponse.json().syncToken, syncHeaders:{authorization:`Bearer ${claimResponse.json().syncToken}`} };
}
