// Synthetic configuration only. No network calls or operational credentials.
export function mainnetEnv() {
  return {
    SOLANA_NETWORK: 'mainnet-beta', MAINNET_CUSTODY_ENABLED: 'true', NODE_ENV: 'production',
    WALLET_SIGNING_MODE: 'remote', DASHBOARD_REQUIRE_MFA: 'true', DEPOSIT_SCANNER_ENABLED: 'true',
    DEPOSIT_RECONCILIATION_ENABLED: 'true', WITHDRAWAL_RECONCILIATION_ENABLED: 'true', WEBHOOK_DELIVERY_ENABLED: 'true',
    SOLANA_EXPECTED_GENESIS_HASH: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    SOLANA_RPC_URL: 'https://rpc.example.com',
    DATABASE_URL: 'postgresql://control:test@ep-test.example.com/mainnet?sslmode=verify-full',
    TENANT_DATABASE_URL: 'postgresql://tenant:test@ep-test-pooler.example.com/mainnet?sslmode=verify-full',
    DEPOSIT_WORKER_DATABASE_URL: 'postgresql://deposit:test@ep-test.example.com/mainnet?sslmode=verify-full',
    SIGNER_SOCKET_PATH: '/run/signer/sign.sock', AUTHORITY_SOCKET_PATH: '/run/authority/auth.sock',
    SIGNER_TRANSPORT_TOKEN: 's'.repeat(64), AUTHORITY_TRANSPORT_TOKEN: 'a'.repeat(64),
    API_ACCESS_KEY: 'k'.repeat(64), ENCRYPTION_KEY: 'a'.repeat(64), TENANT_CONTEXT_HMAC_KEY: 'b'.repeat(64)
  };
}
