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
  if (!env.SOLANA_RPC_URL || new URL(env.SOLANA_RPC_URL).protocol !== 'https:') throw new Error('Explicit HTTPS Mainnet RPC required');
  for (const key of ['TENANT_DATABASE_URL', 'DEPOSIT_WORKER_DATABASE_URL', 'SIGNER_SOCKET_PATH', 'AUTHORITY_SOCKET_PATH']) {
    if (!env[key]) throw new Error(`Mainnet requires ${key}`);
  }
  if (env.DASHBOARD_COOKIE_SECURE === 'false') throw new Error('Insecure dashboard cookies are forbidden on Mainnet');
}
