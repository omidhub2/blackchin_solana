/** The cross-tenant control plane needs DML/BYPASSRLS, never schema ownership.
 * Tenant requests and deposit workers keep their separate restricted logins. */
export async function assertApplicationRuntimeRole(db) {
  const { rows } = await db.query(`SELECT
    session_user = current_user AS direct_login,
    r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
    has_database_privilege(current_user, current_database(), 'CREATE') AS database_ddl,
    EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('public', 'private')
      AND has_schema_privilege(current_user, n.oid, 'CREATE')) AS schema_ddl,
    EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p','S','v','m')
      AND pg_has_role(current_user, c.relowner, 'USAGE')) AS owns_objects,
    has_table_privilege(current_user, 'public.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') AS migration_write
    FROM pg_roles r WHERE r.rolname=current_user`);
  const row = rows[0];
  if (!row || !row.direct_login || !row.rolbypassrls || row.rolsuper || row.rolcreatedb ||
      row.rolcreaterole || row.rolreplication || row.database_ddl || row.schema_ddl ||
      row.owns_objects || row.migration_write) {
    throw new Error('Mainnet application login must use DML-only BYPASSRLS privileges without schema ownership or migration writes');
  }
  return true;
}
