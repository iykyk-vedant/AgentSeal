import { randomBytes, randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../../apps/api/src/app.ts';
import { migrate } from '../../apps/api/src/migrate.ts';
import { createSessionToken, hashSessionToken, hashPassword } from '../../apps/api/src/auth/service.ts';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m04_test';
const parsed = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) || parsed.pathname !== '/agentseal_m04_test') {
  throw new Error('M04 tests require the dedicated loopback agentseal_m04_test database.');
}

export const pool = new Pool({ connectionString: databaseUrl });
const receipts = new Map();
const testRunId = randomUUID();
export const testDepositVerifier = {
  async verify({ transactionId }) { return receipts.get(transactionId) ?? null; },
};
export const app = createApp({ pool, depositVerifier: testDepositVerifier });

before(async () => { await migrate(pool); await app.ready(); });
after(async () => { await app.close(); await pool.end(); });

export async function fixture(role = 'owner') {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const rawSession = createSessionToken();
  const password = `m04-fixture-${randomBytes(12).toString('hex')}`;
  const email = `${tenantId}@example.test`;
  await pool.query('INSERT INTO agentseal.tenants(id,name) VALUES($1,$2)', [tenantId, `m04-${tenantId}`]);
  await pool.query('INSERT INTO agentseal.users(id,email,password_hash) VALUES($1,$2,$3)', [userId,email,await hashPassword(password)]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2)', [tenantId,userId]);
  await pool.query('INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId,userId,role]);
  await pool.query('INSERT INTO agentseal.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'1 hour\')', [hashSessionToken(rawSession),userId]);
  const projectId = randomUUID();
  await pool.query('INSERT INTO agentseal.projects(id,tenant_id,name,created_by) VALUES($1,$2,$3,$4)', [projectId,tenantId,'m04-project',userId]);
  return { tenantId,userId,email,password,projectId,headers:{authorization:`Bearer ${rawSession}`,'x-tenant-id':tenantId} };
}

export function registerVerifiedTestReceipt(transactionId, amountCents, overrides = {}) {
  receipts.set(transactionId, {
    network: 'hedera-testnet',
    asset: 'USDC',
    transactionId,
    recipient: '0.0.123456',
    payerAccount: '0.0.789',
    amountCents,
    verifiedAt: new Date().toISOString(),
    ...overrides,
  });
}

export async function deposit(actor, transactionId, amountCents) {
  const uniqueTransactionId=`${transactionId}-${testRunId}`;
  registerVerifiedTestReceipt(uniqueTransactionId,amountCents);
  return app.inject({method:'POST',url:'/v1/deposits/verify',headers:actor.headers,payload:{network:'hedera-testnet',transactionId:uniqueTransactionId}});
}

export async function wallet(actor) {
  return app.inject({method:'GET',url:'/v1/wallet',headers:actor.headers});
}

export async function createTask(actor, { idempotencyKey = randomUUID() } = {}) {
  return app.inject({
    method:'POST',url:`/v1/projects/${actor.projectId}/tasks`,headers:{...actor.headers,'idempotency-key':idempotencyKey},
    payload:{prompt:'M04 synthetic billing fixture'},
  });
}

export async function billingService() {
  return import('../../packages/billing/src/service.ts').catch(() => null);
}
