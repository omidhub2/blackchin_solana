/** Read-only Mainnet deployment evidence. Load external env files with Node's
 * --env-file flags. No dotenv fallback, migration, signing or broadcasting. */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import { assertMainnetRuntime, CUSTODY_GENESIS } from '../src/infrastructure/security/custody-network.js';
import { assertApplicationRuntimeRole, assertMainnetWalletIsolation } from '../src/infrastructure/security/application-runtime-role.js';
import { assertTenantRuntimeRole } from '../src/infrastructure/security/tenant-context.js';
import { assertDepositWorkerRuntimeRole } from '../src/infrastructure/security/deposit-worker-role.js';
import { loadMigrationFiles, createMigrationPlan } from './migrate.js';
import { createCustodyProbe } from '../src/infrastructure/security/custody-probe.js';

export async function runMainnetPreflight({ env = process.env, configOnly = false, probeReadiness = false, beforeActivation = false, report = console.log } = {}) {
  let passed = true;
  async function check(name, operation) {
    try { await operation(); report(JSON.stringify({ check: name, ok: true })); }
    catch { passed = false; report(JSON.stringify({ check: name, ok: false })); }
  }
  await check('mainnet_configuration', () => {
    if (env.SOLANA_NETWORK !== 'mainnet-beta') throw new Error('Mainnet configuration required');
    assertMainnetRuntime(env);
  });
  if (!passed || configOnly) return passed;
  const { default: pg } = await import('pg');
  const pools = ['DATABASE_URL', 'TENANT_DATABASE_URL', 'DEPOSIT_WORKER_DATABASE_URL'].map(key =>
    new pg.Pool({ connectionString: env[key], max: 1, connectionTimeoutMillis: 5000,
      query_timeout: 5000, statement_timeout: 5000, application_name: 'blackchin-mainnet-preflight' }));
  pools.forEach(pool => pool.on('error', () => {}));
  const [control, tenant, deposit] = pools;
  try {
    await check('application_runtime_privileges', () => assertApplicationRuntimeRole(control));
    await check('tenant_runtime_privileges', () => assertTenantRuntimeRole(tenant));
    await check('deposit_runtime_privileges', () => assertDepositWorkerRuntimeRole(deposit));
    await check('migration_checksums', async () => {
      const files = await loadMigrationFiles();
      const { rows } = await control.query('SELECT version,filename,checksum FROM schema_migrations');
      if (createMigrationPlan(files, rows).pending.length) throw new Error('Pending migrations');
    });
    await check('isolated_mainnet_wallets', () => assertMainnetWalletIsolation(control));
    await check('operator_mfa_enrollment', async () => {
      const { rows } = await control.query(`SELECT
        count(*) FILTER (WHERE role='admin' AND totp_envelope IS NOT NULL)::int AS admins,
        count(*) FILTER (WHERE totp_envelope IS NULL)::int AS unenrolled
        FROM dashboard_users WHERE status='active'`);
      if (rows[0].admins < 2 || rows[0].unenrolled !== 0) throw new Error('Enroll all operators and two independent admins');
    });
    if (env.DASHBOARD_AUTH_MODE==='unified') await check('private_dashboard_identity',async()=>{
      if(env.DASHBOARD_IDENTITY_URL!=='http://127.0.0.1:3002')throw new Error('Private identity endpoint required');
      const token=readFileSync(env.DASHBOARD_IDENTITY_READ_TOKEN_FILE,'utf8').trim();
      const response=await fetch(env.DASHBOARD_IDENTITY_URL+'/internal/health',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token}});
      if(!response.ok||(await response.json()).ready!==true)throw new Error('Private dashboard identities unavailable');
    });
    if (beforeActivation) await check('withdrawals_frozen', async () => {
      const { rows } = await control.query('SELECT count(*)::int AS count FROM tenant_withdrawal_policies WHERE enabled=true AND emergency_frozen=false');
      if (rows[0].count) throw new Error('Withdrawal policy already active');
    });
    await check('canonical_rpc_genesis', async () => {
      const response = await fetch(env.SOLANA_RPC_URL, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }) });
      if (!response.ok || (await response.json()).result !== CUSTODY_GENESIS['mainnet-beta']) throw new Error('Wrong RPC');
    });
    for (const component of ['SIGNER', 'AUTHORITY']) await check(`${component.toLowerCase()}_authenticated_probe`,
      createCustodyProbe({ socketPath: env[`${component}_SOCKET_PATH`], token: env[`${component}_TRANSPORT_TOKEN`] }));
    if (probeReadiness) await check('api_authenticated_readiness', async () => {
      const host = env.API_HOST === '::1' ? '[::1]' : '127.0.0.1';
      const response = await fetch(`http://${host}:${env.API_PORT || 3000}/ops/ready`, {
        redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'x-api-key': env.API_ACCESS_KEY } });
      if (!response.ok || (await response.json()).ready !== true) throw new Error('API is not ready');
    });
  } finally { await Promise.all(pools.map(pool => pool.end())); }
  return passed;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const flags = process.argv.slice(2);
  if (flags.some(flag => !['--config-only', '--readiness', '--before-activation'].includes(flag))) {
    console.error('Usage: mainnet-preflight.mjs [--config-only] [--readiness] [--before-activation]');
    process.exitCode = 1;
  } else {
    try {
      const ok = await runMainnetPreflight({ configOnly: flags.includes('--config-only'),
        probeReadiness: flags.includes('--readiness'), beforeActivation: flags.includes('--before-activation') });
      process.exitCode = ok ? 0 : 1;
    } catch { console.error('Mainnet preflight failed; inspect service status locally.'); process.exitCode = 1; }
  }
}
