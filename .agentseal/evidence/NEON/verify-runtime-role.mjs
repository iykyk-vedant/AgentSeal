import { createPool } from '../../../apps/api/src/db.ts';

const pool = createPool();
try {
  const role = await pool.query(`select rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
    from pg_roles where rolname = current_user`);
  const privileges = await pool.query(`select
    has_schema_privilege(current_user, 'agentseal', 'USAGE') as schema_usage,
    has_table_privilege(current_user, 'agentseal.users', 'SELECT') as can_read_users,
    has_table_privilege(current_user, 'agentseal.tenants', 'INSERT') as can_create_tenant,
    has_table_privilege(current_user, 'agentseal.schema_migrations', 'SELECT') as can_read_migrations`);
  const counts = await pool.query('select (select count(*)::int from agentseal.tenants) as tenants, (select count(*)::int from agentseal.users) as users');
  const current = role.rows[0];
  const access = privileges.rows[0];
  if (current.rolname !== 'agentseal_runtime' || current.rolsuper || current.rolcreatedb || current.rolcreaterole || current.rolbypassrls) {
    throw new Error('Runtime database role has unexpected elevated attributes.');
  }
  if (!access.schema_usage || !access.can_read_users || !access.can_create_tenant || access.can_read_migrations) {
    throw new Error('Runtime database role privileges do not match the intended policy.');
  }
  console.log(JSON.stringify({ role: current.rolname, elevatedAttributes: false, migrationMetadataAccess: access.can_read_migrations, tenantRows: counts.rows[0].tenants, userRows: counts.rows[0].users }, null, 2));
} finally {
  await pool.end();
}
