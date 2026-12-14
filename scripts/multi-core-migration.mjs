// Invoked only by the root deployer. Never put the migrator URL in an API env file.
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { createMigrationPlan, loadMigrationFiles, runMigrations } from './migrate.js';

export function validateMigrationTargets(migrator, runtime) {
  const m = new URL(migrator), r = new URL(runtime);
  const host = url => url.hostname.replace(/-pooler(?=\.)/, '');
  if (!['postgres:', 'postgresql:'].includes(m.protocol) || !['postgres:', 'postgresql:'].includes(r.protocol) ||
      host(m) !== host(r) || (m.port || '5432') !== (r.port || '5432') || m.pathname !== '/blackchin_mainnet_v2' || m.pathname !== r.pathname ||
      decodeURIComponent(m.username) !== 'blackchin_mainnet_migrator' || decodeURIComponent(r.username) !== 'blackchin_mainnet_control' ||
      m.searchParams.get('sslmode') !== 'verify-full' || r.searchParams.get('sslmode') !== 'verify-full') throw new Error('Migration target mismatch');
}

async function main() {
  const mode = process.argv[2];
  if (process.getuid?.() !== 0 || !['--check-only', '--apply'].includes(mode)) throw new Error('Root migration operator required');
  validateMigrationTargets(process.env.MULTI_CORE_MIGRATOR_URL, process.env.DATABASE_URL);
  const pool = new pg.Pool({ connectionString: process.env.MULTI_CORE_MIGRATOR_URL,
    max: 1, connectionTimeoutMillis: 10000, statement_timeout: 30000 });
  pool.on('error', () => {});
  try {
    const identity = (await pool.query('SELECT current_user AS role,current_database() AS database')).rows[0];
    if (identity.role !== 'blackchin_mainnet_migrator' || identity.database !== 'blackchin_mainnet_v2') throw new Error('Unexpected migration identity');
    const files = await loadMigrationFiles();
    if (files.length !== 30 || files.at(-1).version !== '0030') throw new Error('Unexpected migration set');
    const applied = (await pool.query('SELECT version,filename,checksum FROM schema_migrations')).rows;
    const plan = createMigrationPlan(files, applied);
    if (plan.applied.length < 29 || plan.pending.some(row => row.version !== '0030')) throw new Error('Only migration 0030 may be pending');
    if (mode === '--apply') {
      await runMigrations({ pool });
      const { rows } = await pool.query(`SELECT
        has_table_privilege('blackchin_mainnet_control','network_profile_drafts','SELECT') AND
        has_table_privilege('blackchin_mainnet_control','network_profile_drafts','INSERT') AND
        has_table_privilege('blackchin_mainnet_control','network_profile_drafts','UPDATE') AND
        has_table_privilege('blackchin_mainnet_control','network_profile_audit','INSERT') AND
        NOT has_table_privilege('blackchin_mainnet_control','network_profile_audit','UPDATE,DELETE,TRUNCATE') AND
        NOT has_table_privilege('blackchin_mainnet_tenant','network_profile_drafts','SELECT,INSERT,UPDATE,DELETE') AND
        NOT has_table_privilege('blackchin_mainnet_deposit','network_profile_drafts','SELECT,INSERT,UPDATE,DELETE') AS allowed`);
      if (rows[0]?.allowed !== true) throw new Error('Network profile privilege verification failed');
    }
    console.log(JSON.stringify({ migration: '0030', targetVerified: true, mode, pending: plan.pending.length }));
  } finally { await pool.end(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => { console.error('Multi-core migration check failed. Target, credentials, history or grants require local inspection; no secrets printed.'); process.exitCode = 1; });
}
