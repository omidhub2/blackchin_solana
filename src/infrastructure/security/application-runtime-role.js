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
      AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_objects,
    EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database()
      AND pg_has_role(current_user, d.datdba, 'MEMBER')) AS owns_database,
    EXISTS (SELECT 1 FROM pg_roles elevated WHERE elevated.rolname <> current_user
      AND (elevated.rolsuper OR elevated.rolcreatedb OR elevated.rolcreaterole OR elevated.rolreplication)
      AND pg_has_role(current_user, elevated.oid, 'MEMBER')) AS elevated_membership,
    has_table_privilege(current_user, 'public.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') AS migration_write
    FROM pg_roles r WHERE r.rolname=current_user`);
  const row = rows[0];
  if (!row || !row.direct_login || !row.rolbypassrls || row.rolsuper || row.rolcreatedb ||
      row.rolcreaterole || row.rolreplication || row.database_ddl || row.schema_ddl ||
      row.owns_objects || row.owns_database || row.elevated_membership || row.migration_write) {
    throw new Error('Mainnet application login must use DML-only BYPASSRLS privileges without schema ownership or migration writes');
  }
  return true;
}

export async function assertMainnetWalletIsolation(db) {
  const { rows } = await db.query(`SELECT
    EXISTS (SELECT 1 FROM wallets) OR
    EXISTS (SELECT 1 FROM hd_wallets WHERE network <> 'mainnet-beta' OR custody_provider <> 'rust-remote') OR
    EXISTS (SELECT 1 FROM wallet_accounts WHERE network <> 'mainnet-beta') OR
    EXISTS (SELECT 1 FROM blockchain_transactions WHERE network <> 'mainnet-beta') AS mixed`);
  if (rows[0]?.mixed !== false) throw new Error('Mainnet requires isolated remote Mainnet wallets and chain records');
}
