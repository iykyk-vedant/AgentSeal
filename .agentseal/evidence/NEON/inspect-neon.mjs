import { createPool } from '../../../apps/api/src/db.ts';

const pool = createPool();
try {
  const current = await pool.query('select current_user as role, current_database() as database, version() as version');
  const roles = await pool.query(`select rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
    from pg_roles where rolname = current_user or rolname = current_user || '_runtime' order by rolname`);
  const tables = await pool.query(`select tablename from pg_tables where schemaname = 'agentseal' order by tablename`);
  const migration = await pool.query('select version from agentseal.schema_migrations order by version');
  const counts = await pool.query('select (select count(*)::int from agentseal.tenants) as tenants, (select count(*)::int from agentseal.users) as users');
  console.log(JSON.stringify({
    connection: { role: current.rows[0].role, database: current.rows[0].database, server: current.rows[0].version.match(/PostgreSQL [^ ]+/)?.[0] },
    roles: roles.rows,
    tables: tables.rows.map((row) => row.tablename),
    migrations: migration.rows.map((row) => row.version),
    accountCounts: counts.rows[0],
  }, null, 2));
} finally {
  await pool.end();
}
