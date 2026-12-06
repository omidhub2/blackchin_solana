# Independent signer verification and operation

This service supports isolated Devnet or explicitly activated Mainnet profiles and canonical native SOL transfers. See ../../docs/MAINNET_VAULT_ROLLOUT.md for configuration and release gates. It has been exercised with disposable PostgreSQL and Vault. Production readiness requires the remaining integration and operational checks below.

## Trust and authorization

Run the API, signer, Vault and approval authority under separate operating-system identities. The authority private key must stay outside the API and signer identities. The signer trusts one configured Ed25519 authority public key. Its signed JSON payload contains the exact operation, tenant, root, account index, network, expiry and nonce. Signing grants also include the sender, destination, integer lamports, exact serialized message and stable business `intentId`.

The authority must independently validate tenant ownership, wallet lifecycle, withdrawal approval, destination, amount, fee policy and network before issuing a grant. A callback injected by the API alone does not establish that independence. The repository now accepts an independent provider through `createRemoteWalletSigner({ signer, authorize })`. The independent approval service is implemented in `scripts/authority-server.mjs`. Its provisioning and runtime configuration are described in `AUTHORITY.md`. Deployment isolation and approval administration still require verification.

Requests use one newline-terminated JSON frame with `token`, base64 `payload` and base64 `signature`. Maximum frame size is 32768 bytes. Payload signatures cover the decoded payload bytes. Payload expiry is at most 120 seconds ahead. Returned signatures are verified by the Node client and transaction adapter.

The signer database owns encrypted roots and registered children. An inactive root or child prevents fresh signing. The nonce and result commit together. A repeated identical nonce replays the recorded result while its grant remains valid. A changed payload with the same nonce fails. Each tenant business intent can produce at most one signed transaction, including when an authority reissues a grant with a different nonce or blockhash. Preserve intent and nonce history during backup and recovery.

## Build and verify

```sh
cargo test --locked --manifest-path nitro/signer-core/Cargo.toml
cargo test --locked --manifest-path nitro/signer-server/Cargo.toml
cargo build --locked --manifest-path nitro/signer-server/Cargo.toml
docker pull postgres:16
docker pull hashicorp/vault:1.20
RUN_SIGNER_INTEGRATION=1 node --test test/signer-integration.test.js
```

The integration test creates containers with unique names, an isolated database and a restricted Vault token. It tests the normal `sendSolWithSigner` entry point using real Rust signatures and a fake broadcasting RPC. It sends no on-chain transaction. Docker must be available. The test cleans up its own containers and temporary directory.

## Dedicated database and environment

Apply `schema.sql` once to a new dedicated signer database. Do not apply it to the application or production database during development. Use a separate runtime login and database ownership identity. Revoke PUBLIC database access and deny the API login CONNECT to this database. The runtime needs SELECT/INSERT on all four signer tables and UPDATE for row locking and request response recording. Restrict actual UPDATE columns to the minimum required where compatible with PostgreSQL row locking. Keep lifecycle changes under a separate administrative identity.

Required service settings follow. Secret files must be regular files of at most 4096 bytes with mode 0600. Place them outside the checkout.

| Setting | Value |
| --- | --- |
| `SIGNER_SOCKET_PATH` | Absolute socket path in an operator-created private runtime directory |
| `SIGNER_TOKEN_FILE` | File containing a random transport token of at least 32 characters |
| `SIGNER_DATABASE_CONFIG_FILE` | File containing libpq settings such as `host=/run/postgresql dbname=blackchin_signer user=blackchin_signer connect_timeout=3` |
| `SIGNER_AUTHORITY_PUBLIC_KEY` | Base58 Ed25519 authority public key |
| `VAULT_ADDR` | Vault origin, HTTPS required for non-loopback hosts |
| `VAULT_SIGNER_TOKEN_FILE` | Vault Agent token sink with signer-only Transit permissions |

Database transport currently requires a local PostgreSQL Unix socket. Configure PostgreSQL authentication and OS permissions for the dedicated signer identity. Cloud PostgreSQL connections need a verified TLS implementation before this service can use them.

Configure the API's remote client with `SIGNER_SOCKET_PATH` and `SIGNER_TRANSPORT_TOKEN`. Grant its OS group traversal of the runtime directory and access to the mode-0660 socket. Keep signer secret files and the database socket inaccessible to that group. The API holds the shared transport token, while the Vault token and database credentials belong to the signer identity.

Vault Transit key `blackchin-envelope` must have type `aes256-gcm96`, `exportable=false`, `allow_plaintext_backup=false` and `deletion_allowed=false`. Grant the signer only encrypt/decrypt on this key. Use persistent Vault with TLS, audit logging and Agent authentication/renewal for deployment. The provider re-reads the Agent sink token for each request. It refuses redirects and uses bounded responses and timeouts. Vault failure rejects the operation.

## Recovery

Back up the signer database, nonce history, intent history and Vault storage consistently. Protect backups with independent encryption and access controls. Vault key loss makes encrypted roots unrecoverable. Restoring only the roots while discarding intent history can allow duplicate signing.

After signer failure, reconcile all persisted application signatures and signer intents before issuing a new grant. Retain the original signed payload and nonce for response recovery. An expired signing grant is rejected. A fresh independent `lookup-intent` approval can recover the existing signature for the exact original message, including while Vault is unavailable. Reconcile that result before considering replacement signing.

The service refuses to unlink existing socket paths. After stopping it, verify that no signer process is listening and that the path is the expected Unix socket before removing a stale socket. Reconcile interrupted operations, then restart. After detecting a closed database connection, the next authenticated operation establishes a fresh connection. An in-flight failed operation returns an error and is never automatically retried.

## Remaining verification

The API and sweeper now accept explicit remote custody configuration and an independent approval service. Root provisioning metadata, public identity recovery and authorized lifecycle transitions are covered by the disposable integration test. Legacy migration, authority key rotation, crash-at-commit tests, resource limits, authenticated operational health and OS deployment isolation still need completion. Remote roots use operator-managed encrypted database and Vault backups. Phrase recovery endpoints reject remote custody operations. Mainnet requires SIGNER_SOLANA_NETWORK=mainnet-beta and MAINNET_CUSTODY_ENABLED=true with a dedicated empty Mainnet signer database. The optional live Devnet test has also passed using explicit operator-authorized wallet funding. A target VPS deployment and its operational isolation checks still require verification.

Process separation on a VPS depends on OS security and operator access. Root can inspect process memory. Sensitive buffers receive best-effort zeroization, and library/network serialization can retain temporary copies.

The authenticated transport also accepts exactly `{ "token": "...", "probe": "health-v1" }`. This readiness-only request does not require or issue an authority capability and cannot derive or sign wallet data. It verifies database availability and an ephemeral Vault Transit wrap/unwrap round trip. It returns only `{ "ok": true, "result": { "ready": true } }`; failures use the existing sanitized rejection. Application remote readiness requires both signer and authority probes.
