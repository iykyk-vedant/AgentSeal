import { randomUUID } from 'node:crypto';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { hashPassword } from './auth/service.js';

const connectionString = process.env.DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';
const databaseUrl = new URL(connectionString);
const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(databaseUrl.hostname) || databaseName !== 'agentseal_m01_test') {
  throw new Error('The development fixture is restricted to the isolated loopback agentseal_m01_test database.');
}

const email = process.env.AGENTSEAL_DEV_EMAIL?.trim().toLowerCase();
const password = process.env.AGENTSEAL_DEV_PASSWORD;
const tenantName = process.env.AGENTSEAL_DEV_TENANT_NAME?.trim() || 'AgentSeal Local Sandbox';
if (!email || !password || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 1024) {
  throw new Error('Set AGENTSEAL_DEV_EMAIL and a 12–1024 character AGENTSEAL_DEV_PASSWORD before creating a local fixture.');
}

const pool = createPool(connectionString);
try {
  await migrate(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const foundTenant = await client.query('SELECT id FROM agentseal.tenants WHERE name = $1 ORDER BY created_at LIMIT 1', [tenantName]);
    const tenantId = (foundTenant.rows[0] as { id: string } | undefined)?.id ?? randomUUID();
    if (foundTenant.rows.length === 0) {
      await client.query('INSERT INTO agentseal.tenants(id, name) VALUES ($1, $2)', [tenantId, tenantName]);
    }
    const foundUser = await client.query('SELECT id FROM agentseal.users WHERE lower(email) = $1 LIMIT 1', [email]);
    const userId = (foundUser.rows[0] as { id: string } | undefined)?.id ?? randomUUID();
    const passwordHash = await hashPassword(password);
    if (foundUser.rows.length === 0) {
      await client.query('INSERT INTO agentseal.users(id, email, password_hash) VALUES ($1, $2, $3)', [userId, email, passwordHash]);
    } else {
      await client.query('UPDATE agentseal.users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
    }
    await client.query(
      'INSERT INTO agentseal.memberships(tenant_id, user_id) VALUES ($1, $2) ON CONFLICT (tenant_id, user_id) DO NOTHING',
      [tenantId, userId],
    );
    await client.query('DELETE FROM agentseal.membership_roles WHERE tenant_id = $1 AND user_id = $2', [tenantId, userId]);
    await client.query(
      "INSERT INTO agentseal.membership_roles(tenant_id, user_id, role) VALUES ($1, $2, 'owner')",
      [tenantId, userId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  console.info('Local AgentSeal owner fixture is ready. Password was not printed.');
} finally {
  await pool.end();
}
