import pg from 'pg';

const client = new pg.Client({ connectionString: 'postgresql://postgres@127.0.0.1:55432/postgres' });
await client.connect();
const found = await client.query("select 1 from pg_database where datname = 'agentseal_m04_test'");
if (found.rowCount) {
  await client.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = 'agentseal_m04_test' and pid <> pg_backend_pid()");
  await client.query('drop database agentseal_m04_test');
}
const verify = await client.query("select count(*)::int as n from pg_database where datname = 'agentseal_m04_test'");
await client.end();
if (verify.rows[0].n !== 0) throw new Error('Disposable M04 database still exists');
console.log('Disposable local database agentseal_m04_test was absent or dropped and is verified absent.');
