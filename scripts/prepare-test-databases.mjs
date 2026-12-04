import assert from 'node:assert/strict';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_ADMIN_URL;
assert.ok(connectionString, 'TEST_DATABASE_ADMIN_URL is required to prepare disposable test databases');

const databaseUrl = new URL(connectionString);
assert.ok(['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname), 'Test database setup only permits loopback PostgreSQL');
assert.equal(databaseUrl.pathname, '/postgres', 'Test database setup must connect to the local postgres maintenance database');

const databases = ['agentseal_m01_test', 'agentseal_m04_test', 'agentseal_m05_test'];
const pool = new Pool({ connectionString, max: 1 });

try {
  const client = await pool.connect();
  try {
    for (const database of databases) {
      const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
      if (result.rowCount === 0) await client.query(`CREATE DATABASE "${database}"`);
    }
  } finally {
    client.release();
  }
  console.log(`Prepared ${databases.length} isolated AgentSeal test databases.`);
} finally {
  await pool.end();
}
