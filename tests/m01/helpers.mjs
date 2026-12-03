import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../../apps/api/src/app.ts';
import { migrate } from '../../apps/api/src/migrate.ts';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';
const parsedDatabaseUrl = new URL(databaseUrl);
assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsedDatabaseUrl.hostname), 'M01 destructive fixtures only run against loopback Postgres');

export const pool = new Pool({ connectionString: databaseUrl });
export const app = createApp({ pool });

before(async () => {
  await migrate(pool);
  await app.ready();
});

after(async () => {
  await app.close();
  await pool.end();
});

async function seedIdentity(role, tenantId = randomUUID()) {
  const userId = randomUUID();
  const rawToken = `m01-test-${randomUUID()}`;
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  await pool.query('INSERT INTO agentseal.tenants (id, name) VALUES ($1, $2)', [tenantId, `tenant-${tenantId}`]);
  await pool.query('INSERT INTO agentseal.users (id, email, password_hash) VALUES ($1, $2, $3)', [userId, `${userId}@example.test`, 'test-fixture-no-login']);
  await pool.query('INSERT INTO agentseal.memberships (tenant_id, user_id) VALUES ($1, $2)', [tenantId, userId]);
  await pool.query('INSERT INTO agentseal.membership_roles (tenant_id, user_id, role) VALUES ($1, $2, $3)', [tenantId, userId, role]);
  await pool.query('INSERT INTO agentseal.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval \'1 hour\')', [tokenHash, userId]);
  // Test fixture funding only. Production deposits require a verified receipt adapter.
  const depositId = randomUUID();
  const transactionId = `m01-fixture-${depositId}`;
  await pool.query(`INSERT INTO agentseal.credit_deposits(id,tenant_id,network,asset,transaction_id,recipient,amount_cents,verified_at)
    VALUES($1,$2,'test-fixture','TEST',$3,'local-test-only',1000,now())`, [depositId,tenantId,transactionId]);
  await pool.query(`INSERT INTO agentseal.credit_ledger_entries(id,tenant_id,entry_type,amount_cents,deposit_id)
    VALUES($1,$2,'DEPOSIT',1000,$3)`, [randomUUID(),tenantId,depositId]);
  return { tenantId, userId, authorization: `Bearer ${rawToken}` };
}

export async function fixture(role = 'owner') {
  const actor = await seedIdentity(role);
  const other = await seedIdentity('owner');
  return {
    ...actor,
    other,
    async createProject(name = 'test-project', tenantId = actor.tenantId, createdBy = actor.userId) {
      const id = randomUUID();
      await pool.query('INSERT INTO agentseal.projects (id, tenant_id, name, created_by) VALUES ($1, $2, $3, $4)', [id, tenantId, name, createdBy]);
      return { id, tenantId, name, createdBy };
    },
    async createTask(projectId, prompt = 'Add a tested greeting function.', key = randomUUID(), authorization = actor.authorization) {
      return app.inject({
        method: 'POST', url: `/v1/projects/${projectId}/tasks`, headers: { authorization, 'idempotency-key': key }, payload: { prompt },
      });
    },
    async seedTask(projectId, state = 'QUEUED', tenantId = actor.tenantId, createdBy = actor.userId) {
      const id = randomUUID();
      const prompt = 'Fixture task prompt';
      const promptHash = createHash('sha256').update(prompt).digest('hex');
      const requestHash = createHash('sha256').update(`${projectId}\n${prompt}`).digest('hex');
      await pool.query(
        `INSERT INTO agentseal.tasks (id, tenant_id, project_id, created_by, idempotency_key, request_sha256, prompt, prompt_sha256, state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, tenantId, projectId, createdBy, randomUUID(), requestHash, prompt, promptHash, state],
      );
      return { id, prompt };
    },
  };
}
