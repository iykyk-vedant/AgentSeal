import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createPool } from '../../../apps/api/src/db.ts';

const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error('Migration-owner DATABASE_URL must be supplied from the ignored migration env file.');
const parsed = new URL(adminUrl);
if (parsed.username !== 'neondb_owner' || parsed.hostname !== 'ep-fancy-block-bd5lynde-pooler.c-8.us-east-2.aws.neon.tech' || parsed.pathname !== '/neondb'
  || parsed.searchParams.get('sslmode') !== 'require' || parsed.searchParams.get('channel_binding') !== 'require') {
  throw new Error('Refusing to provision a role on an unexpected database endpoint.');
}
const password = randomBytes(48).toString('base64url');
const admin = createPool(adminUrl);
const client = await admin.connect();
try {
  const exists = await client.query("select 1 from pg_roles where rolname = 'agentseal_runtime'");
  if (exists.rowCount) throw new Error('agentseal_runtime already exists; refusing to rotate or replace it automatically.');
  await client.query('begin');
  try {
    await client.query(`create role agentseal_runtime login password '${password}' nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls`);
    await client.query('grant connect on database neondb to agentseal_runtime');
    await client.query('grant usage on schema agentseal to agentseal_runtime');
    await client.query('grant select, insert, update, delete on all tables in schema agentseal to agentseal_runtime');
    await client.query('revoke all on agentseal.schema_migrations from agentseal_runtime');
    await client.query('grant usage, select on all sequences in schema agentseal to agentseal_runtime');
    await client.query('alter default privileges for role neondb_owner in schema agentseal grant select, insert, update, delete on tables to agentseal_runtime');
    await client.query('alter default privileges for role neondb_owner in schema agentseal grant usage, select on sequences to agentseal_runtime');
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
} finally {
  client.release();
  await admin.end();
}

const runtimeUrl = new URL(adminUrl);
runtimeUrl.username = 'agentseal_runtime';
runtimeUrl.password = password;
const envPath = new URL('../../../apps/api/.env', import.meta.url);
const previous = await readFile(envPath, 'utf8');
const next = previous.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${runtimeUrl.toString()}`);
if (next === previous) throw new Error('Could not replace the local DATABASE_URL setting.');
await writeFile(envPath, next, 'utf8');
console.log('Created a non-admin Neon runtime role and updated ignored apps/api/.env. Generated password was not printed.');
