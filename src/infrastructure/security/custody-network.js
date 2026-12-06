// Canonical cluster identity: https://edge.docs.solanalabs.com/clusters/available
export const CUSTODY_GENESIS = Object.freeze({
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
});
export function assertCustodyNetwork(network, env = process.env) {
  if (!Object.hasOwn(CUSTODY_GENESIS, network)) throw new Error('Unsupported custody network');
  if (network === 'mainnet-beta' && env.MAINNET_CUSTODY_ENABLED !== 'true') {
    throw new Error('Mainnet custody requires explicit activation');
  }
  return CUSTODY_GENESIS[network];
}
export function assertMainnetRuntime(env = process.env) {
  if (env.SOLANA_NETWORK !== 'mainnet-beta') return;
  assertCustodyNetwork(env.SOLANA_NETWORK, env);
  for (const [key, value] of Object.entries({ NODE_ENV: 'production', WALLET_SIGNING_MODE: 'remote',
    DASHBOARD_REQUIRE_MFA: 'true', DEPOSIT_SCANNER_ENABLED: 'true', DEPOSIT_RECONCILIATION_ENABLED: 'true',
    WITHDRAWAL_RECONCILIATION_ENABLED: 'true', WEBHOOK_DELIVERY_ENABLED: 'true' })) {
    if (env[key] !== value) throw new Error(`Mainnet requires ${key}=${value}`);
  }
  if (env.SOLANA_EXPECTED_GENESIS_HASH !== CUSTODY_GENESIS['mainnet-beta']) throw new Error('Mainnet genesis hash mismatch');
  let rpc;
  try { rpc = new URL(env.SOLANA_RPC_URL); } catch { throw new Error('Explicit HTTPS Mainnet RPC required'); }
  if (rpc.protocol !== 'https:' || rpc.username || rpc.password || rpc.hash) throw new Error('Explicit HTTPS Mainnet RPC without userinfo or fragment required');
  for (const key of ['TENANT_DATABASE_URL', 'DEPOSIT_WORKER_DATABASE_URL', 'SIGNER_SOCKET_PATH', 'AUTHORITY_SOCKET_PATH']) {
    if (!env[key]) throw new Error(`Mainnet requires ${key}`);
  }
  if (env.DASHBOARD_COOKIE_SECURE === 'false') throw new Error('Insecure dashboard cookies are forbidden on Mainnet');
  assertMainnetConnections(env);
}

// Pure validation shared by startup and the operator preflight. Never include
// supplied URLs/tokens in errors: RPC URLs may contain provider API keys.
function assertMainnetConnections(env) {
  const databases = [];
  for (const key of ['DATABASE_URL', 'TENANT_DATABASE_URL', 'DEPOSIT_WORKER_DATABASE_URL']) {
    let url;
    try { url = new URL(env[key]); } catch { throw new Error(`Invalid ${key}`); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
        !url.username || url.pathname.length < 2 || url.hash ||
        url.searchParams.get('sslmode') !== 'verify-full') {
      throw new Error(`${key} requires a PostgreSQL database and sslmode=verify-full`);
    }
    // Neon pooled/direct endpoints address the same branch database.
    databases.push({ host: url.hostname.replace(/-pooler(?=\.)/, ''),
      port: url.port || '5432', database: url.pathname, user: url.username });
  }
  if (databases.some(db => db.host !== databases[0].host || db.port !== databases[0].port || db.database !== databases[0].database)) {
    throw new Error('Mainnet database connections must target the same application database');
  }
  if (new Set(databases.map(db => db.user)).size !== 3) throw new Error('Mainnet requires three distinct application database logins');
  for (const key of ['SIGNER_SOCKET_PATH', 'AUTHORITY_SOCKET_PATH']) {
    if (!env[key]?.startsWith('/') || env[key].includes('\0')) throw new Error(`Invalid absolute Unix ${key}`);
  }
  if (env.SIGNER_SOCKET_PATH === env.AUTHORITY_SOCKET_PATH) throw new Error('Custody sockets must be distinct');
  for (const key of ['SIGNER_TRANSPORT_TOKEN', 'AUTHORITY_TRANSPORT_TOKEN', 'API_ACCESS_KEY']) {
    if (typeof env[key] !== 'string' || env[key].length < 32 || /REPLACE|CHANGEME/i.test(env[key])) throw new Error(`Invalid ${key}`);
  }
  if (env.SIGNER_TRANSPORT_TOKEN === env.AUTHORITY_TRANSPORT_TOKEN) throw new Error('Custody tokens must be distinct');
  for (const key of ['ENCRYPTION_KEY', 'TENANT_CONTEXT_HMAC_KEY']) {
    if (!/^[a-fA-F0-9]{64}$/.test(env[key] ?? '')) throw new Error(`Invalid ${key}`);
  }
  if (env.ENCRYPTION_KEY === env.TENANT_CONTEXT_HMAC_KEY) throw new Error('Application encryption and tenant context keys must be distinct');
  if (env.HEALTH_RPC_REQUIRED === 'false') throw new Error('Mainnet requires RPC readiness');
  if (env.API_HOST && !['127.0.0.1', '::1'].includes(env.API_HOST)) throw new Error('Mainnet API must bind to loopback behind TLS');
  if (env.DEPOSIT_SCANNER_SCOPE && env.DEPOSIT_SCANNER_SCOPE !== 'all') throw new Error('Mainnet deposit scanner must cover all wallets');
  // Automated sweeps still use the legacy local-key path. Independent remote
  // approval for that execution path has not been implemented or qualified.
  if (['SWEEPER_ENABLED', 'SWEEPER_EXECUTION_ENABLED', 'SWEEPER_MAINNET_EXECUTION_ENABLED'].some(key => env[key] === 'true')) {
    throw new Error('Mainnet automated sweeping is not qualified; keep all sweeper switches false');
  }
}
