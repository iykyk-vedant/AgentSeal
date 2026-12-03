import { randomUUID } from 'node:crypto';
import { createPool } from '../../../apps/api/src/db.ts';
import { hashPassword } from '../../../apps/api/src/auth/service.ts';

const email = process.env.AGENTSEAL_BOOTSTRAP_EMAIL?.trim().toLowerCase();
const tenantName = process.env.AGENTSEAL_BOOTSTRAP_TENANT_NAME?.trim() || 'AgentSeal Workspace';
const password = process.env.AGENTSEAL_BOOTSTRAP_PASSWORD;
const dryRun = process.argv.includes('--dry-run');
const url = new URL(process.env.DATABASE_URL ?? '');
if (url.username !== 'agentseal_runtime' || url.hostname !== 'ep-fancy-block-bd5lynde-pooler.c-8.us-east-2.aws.neon.tech' || url.pathname !== '/neondb') {
  throw new Error('Refusing initial-owner provisioning outside the configured Neon runtime database.');
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || tenantName.length < 1 || tenantName.length > 120) {
  throw new Error('Set a valid bootstrap email and tenant name in the ignored API .env file.');
}
if (!dryRun && (!password || password.length < 12 || password.length > 1024)) {
  throw new Error('Enter an initial-owner password of 12 to 1024 characters at the hidden prompt.');
}

const pool = createPool();
const client = await pool.connect();
try {
  await client.query('begin');
  await client.query("select pg_advisory_xact_lock(hashtextextended('agentseal:initial-owner-bootstrap', 0))");
  const existing = await client.query('select (select count(*)::int from agentseal.users) as users, (select count(*)::int from agentseal.tenants) as tenants');
  if (existing.rows[0].users !== 0 || existing.rows[0].tenants !== 0) {
    throw new Error('Initial-owner provisioning is closed because Neon already contains a user or tenant.');
  }
  if (dryRun) {
    await client.query('rollback');
    console.log('Bootstrap preflight passed: runtime role can connect, and Neon is empty and ready for the initial owner.');
  } else {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const passwordHash = await hashPassword(password);
    await client.query('insert into agentseal.tenants(id,name) values($1,$2)', [tenantId, tenantName]);
    await client.query('insert into agentseal.users(id,email,password_hash) values($1,$2,$3)', [userId, email, passwordHash]);
    await client.query('insert into agentseal.memberships(tenant_id,user_id) values($1,$2)', [tenantId, userId]);
    await client.query("insert into agentseal.membership_roles(tenant_id,user_id,role) values($1,$2,'owner')", [tenantId, userId]);
    await client.query('commit');
    console.log('Initial AgentSeal owner account and workspace created. Password and email were not printed.');
  }
} catch (error) {
  await client.query('rollback').catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
