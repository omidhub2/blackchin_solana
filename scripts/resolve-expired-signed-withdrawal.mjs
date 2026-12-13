/** Explicit operator CLI. Never signs/broadcasts; apply keeps all signed evidence. */
import pg from 'pg';
import { resolveExpiredSignedWithdrawal } from '../src/core/withdrawals/expired-signed-withdrawal.js';

const [tenantId, idempotencyKey, mode = '--check-only'] = process.argv.slice(2);
if (process.env.SOLANA_NETWORK !== 'mainnet-beta' || !['--check-only', '--resolve-expired'].includes(mode)) {
  throw new Error('Use the Mainnet env and TENANT KEY --check-only or --resolve-expired');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL,
  max: 1, connectionTimeoutMillis: 8000, statement_timeout: 10000, application_name: 'blackchin-expiry-resolution' });
pool.on('error', () => {});
async function rpc(endpoint, method, params) {
  try {
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (!response.ok) throw new Error();
    const body = await response.json();
    if (body.error || !Object.hasOwn(body, 'result')) throw new Error();
    return body.result;
  } catch { throw new Error('RPC_CHECK_FAILED'); }
}
try {
  console.log(JSON.stringify(await resolveExpiredSignedWithdrawal({ db: pool, tenantId, idempotencyKey,
    endpoints: [process.env.SOLANA_RPC_URL, 'https://api.mainnet-beta.solana.com'], rpc,
    apply: mode === '--resolve-expired' }), null, 2));
} catch (error) {
  const code = /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message ?? '') ? error.message : 'RESOLUTION_STOPPED';
  console.error(JSON.stringify({ resolved: false, code,
    sqlState: /^[0-9A-Z]{5}$/.test(error.code ?? '') ? error.code : undefined,
    constraint: /^[A-Za-z0-9_]{1,100}$/.test(error.constraint ?? '') ? error.constraint : undefined,
    table: /^[A-Za-z0-9_]{1,100}$/.test(error.table ?? '') ? error.table : undefined })); process.exitCode = 1;
} finally { await pool.end(); }
