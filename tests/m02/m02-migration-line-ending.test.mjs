import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { migrate } from '../../apps/api/src/migrate.ts';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';
const parsedDatabaseUrl = new URL(databaseUrl);
assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsedDatabaseUrl.hostname), 'migration regression test only runs against loopback Postgres');

test('M02 clean checkout accepts unchanged migrations with Windows CRLF checkout', async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await assert.doesNotReject(() => migrate(pool));
  } finally {
    await pool.end();
  }
});
