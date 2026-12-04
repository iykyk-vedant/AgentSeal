import pg from 'pg';

const client = new pg.Client({ connectionString: 'postgresql://postgres@127.0.0.1:55432/postgres' });
await client.connect();
const found = await client.query("select 1 from pg_database where datname = 'agentseal_m04_test'");
if (!found.rowCount) await client.query('create database agentseal_m04_test');
const verify = await client.query("select count(*)::int as n from pg_database where datname = 'agentseal_m04_test'");
await client.end();
if (verify.rows[0].n !== 1) throw new Error('Could not verify disposable M04 database');
console.log('Dedicated local test database agentseal_m04_test exists for clean-checkout verification.');
