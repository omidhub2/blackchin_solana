# Personal VPS deployment and recovery

These units target Linux with 2 vCPU and 4 GB RAM. They are deployment templates. They have not been installed or load-tested on the target VPS. Build release artifacts off the VPS and install the exact verified commit under `/opt/blackchin`. Keep PostgreSQL, Vault, API, signer and authority versions pinned in the deployment manifest.

For the staged, repeatable host bootstrap procedure, see [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md).

## Identity and files

Use separate OS users for the API, signer, authority and persistent Vault. The API needs membership only in the two RPC socket groups. The signer and authority secret directories must be mode 0700 and their secret files mode 0600. The API must have no access to the authority private key, signer database credentials or Vault token sink.

Use dedicated signer and authority databases with separate owners and runtime logins. Revoke PUBLIC CONNECT on both databases and grant only their dedicated users. Configure local PostgreSQL authentication with peer mappings or SCRAM. Check `fsync=on`, `full_page_writes=on` and durable storage. The signer and authority explicitly request synchronous commits. The API may use its independently configured application database.

Apply application migration 0019 first in an isolated staging database and verify existing legacy ciphertexts and ownership. This migration adds custody metadata and permits NULL mnemonic fields for remote roots. It performs no wallet conversion. Apply the separate signer and authority schema files only to their dedicated databases.

Build with locked dependencies. Install `blackchin-signer-server` under `/opt/blackchin/bin`. Install the Node application and dependencies under `/opt/blackchin/app`. Adjust executable paths in the supplied units to the installed versions. Keep the installation read-only to service users.

Set the signer environment file to the following values, replacing the public key and Vault hostname with verified deployment values.

```ini
SIGNER_SOCKET_PATH=/run/blackchin-signer/sign.sock
SIGNER_TOKEN_FILE=/etc/blackchin-signer/transport-token
SIGNER_DATABASE_CONFIG_FILE=/etc/blackchin-signer/database.conf
SIGNER_AUTHORITY_PUBLIC_KEY=REPLACE_WITH_AUTHORITY_PUBLIC_KEY
VAULT_ADDR=https://vault.example.invalid:8200
VAULT_SIGNER_TOKEN_FILE=/run/blackchin-vault-agent/token
```

The authority environment file uses these paths and an independently configured Devnet RPC.

```ini
AUTHORITY_SOCKET_PATH=/run/blackchin-authority/authority.sock
AUTHORITY_TOKEN_FILE=/etc/blackchin-authority/transport-token
AUTHORITY_PRIVATE_KEY_FILE=/etc/blackchin-authority/signing-key.pem
AUTHORITY_DATABASE_CONFIG_FILE=/etc/blackchin-authority/database.json
AUTHORITY_SOLANA_RPC_URL=https://api.devnet.solana.com
```

Set the API to `WALLET_SIGNING_MODE=remote`, the two socket paths and their respective transport tokens. Preserve its other application settings. Configure approvals through a separate administrator identity using `nitro/signer-server/AUTHORITY.md`.

Systemd owns the two runtime directories and removes them when their services stop. Only runtime sockets belong in those directories. Secret files and persistent state belong elsewhere. This permits a restart after a crash while the Rust service continues to refuse arbitrary path deletion. Review the runtime directory lifecycle against the systemd version installed on the VPS. [Systemd execution configuration](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#RuntimeDirectory=)

The memory limits are initial budgets for the two security services. Measure API, dashboard, Vault and PostgreSQL usage under the expected workload before changing them. A service restart after an out-of-memory kill still requires transaction reconciliation.

## Vault

Use persistent Vault storage with TLS, protected unseal material and audit logging. The development Vault container is intended for tests. Provision a non-exportable AES-256-GCM Transit key named `blackchin-envelope`, with plaintext backup and deletion disabled. Restrict the signer AppRole policy to encrypt/decrypt on that key. Keep initialization and administrative credentials outside all application identities.

The supplied Agent example renews its signer token and writes a mode-0600 sink. Configure the real AppRole credentials and rotate its SecretID under the operator's credential lifecycle. Monitor authentication and renewal failures. The Rust provider reads the sink for each request and fails closed when it is missing or invalid. Use a Vault server certificate trusted by the Rust TLS provider. [Vault Agent file sink](https://developer.hashicorp.com/vault/docs/agent-and-proxy/autoauth/sinks/file)

## Backup and recovery

Quiesce new wallet and signing operations before taking a coordinated recovery checkpoint. Record the deployed commit, application migration checksums, signer database position, authority database position and Vault key versions. Back up the application database, signer roots and all nonce/intent history, authority approvals and consumed capabilities, and Vault persistent storage. Encrypt backup material under an independently held recovery key and verify restore access.

Test restores on an isolated host with signing and broadcasting disabled. Compare stored public keys and all derived child identities. Confirm tenant ownership, inactive wallet states, consumed approvals and signed intents. Recover every application operation whose signer intent committed before its application signature was recorded. Reconcile known signatures against the configured Devnet RPC before considering replacement signing. A matching business intent must retain its original identity.

Rotate Vault keys through the operator role and verify decryption of envelopes from every retained version. For authority signing-key rotation, stop issuance, let the 120-second maximum grant window pass, reconcile pending operations, and update the authority private key and signer public key together. Preserve approval and intent histories. The current protocol trusts one authority key at a time.

## Offline legacy preparation

The separate `legacy-envelope` binary validates a supplied encrypted HD snapshot against every public child included in that snapshot. It accepts only the documented legacy AAD and the explicitly selected key version. Tenant assignment must be established by the operator from verified ownership records.

```sh
legacy-envelope snapshot.json legacy-keys.json
legacy-envelope snapshot.json legacy-keys.json --seal-output converted-envelope.json
```

The legacy key file contains a `versions` object mapping version numbers to 64 hexadecimal characters and must have mode 0600. The snapshot contains `tenantId`, `hdWalletId`, `network`, `keyVersion`, `ciphertext`, `iv`, `authTag` and `children`, with each child containing `accountIndex` and `publicKey`. The tool supports Devnet HD snapshots. The default action performs validation only. Sealing uses signer Vault credentials and atomically creates a new encrypted output file without replacing existing files. Both actions report a source digest and leave databases untouched.

An actual cutover remains an operator-controlled procedure. Freeze legacy signing, verify a complete snapshot and ownership map, retain encrypted backups, stage the converted envelope in an inactive signer root, verify every public identity, update application custody metadata and activate through independent approvals. Handle standalone keypairs separately because they cannot be converted into an HD derivation without changing addresses. This task has exercised only a public regression fixture and has performed no real wallet migration.

## Deployment gate

Before enabling a target deployment, verify service user isolation, database privileges, persistent Vault unseal/restart, Agent renewal, backup restore, authenticated dashboard access, independent approvals and real disposable Devnet transactions. Confirm no pending financial operation was duplicated after process or database failure. Local integration success does not establish these operational results on the VPS.

## Devnet verification status

The disposable live test is available with `RUN_SIGNER_DEVNET=1 node --test test/signer-integration.test.js`. It verifies the Devnet genesis hash before requesting 0.01 test SOL and transferring 0.001 test SOL through the independent authority and Rust signer. `DEVNET_TEST_RPC_URL` can select a verified HTTPS Devnet provider and `DEVNET_FUNDING_RPC_URL` can select its faucet-enabled Devnet endpoint. Store provider credentials outside Git.

On 2026-11-29, the public Devnet RPC passed the genesis check but rejected funding with HTTP 410 because its RPC faucet is closed. No transfer was broadcast. A faucet-enabled provider or another supported funding method is required to finish this live verification. The official guide documents this public-RPC limitation. [Solana test funding guide](https://solana.com/developers/cookbook/development/airdrops-and-faucets)


On 2026-11-29, live Devnet verification subsequently passed using an operator-authorized existing Devnet wallet. The explicit `DEVNET_FUNDING_WALLET` option transferred 0.002 test SOL to the disposable Rust wallet, which then transferred 0.001 test SOL through the independent authority and signer. Both transactions were independently checked as finalized and successful. Each transaction cost 5000 lamports.

The existing-wallet funding helper is test-only and opt-in. It verifies the Devnet genesis hash before reading the selected encrypted standalone key in a read-only database transaction. It uses the existing legacy crypto helpers in the short-lived test process and clears key buffers after funding. The application remote-custody path continues to use Rust and independent approvals. Store the funding wallet setting outside Git and run live funding only with the wallet owner's authorization. No wallet migration or source database writes occur in this test.

The live scenario was extended on 2026-11-29 to use the deposit scanner, application withdrawal policy, tenant withdrawal service and sweeper against the disposable application database. A 0.002 test SOL deposit was recorded once, a 0.001 test SOL withdrawal was persisted before broadcast and recorded in the ledger, and the 0.00099 test SOL remainder was swept to an operator-selected destination. Independent finalized transaction evidence completed the sweep. Repeating deposit scanning, withdrawal submission and the completed sweep produced no duplicate ledger rows or new payments. Source-wallet database access remained read-only. `DEVNET_TEST_DESTINATION` selects an explicit receiving wallet for both withdrawal and sweep in live mode.

## Local recovery evidence

`RUN_SIGNER_INTEGRATION=1 node --test test/signer-integration.test.js` now uses an initialized, manually unsealed Vault with filesystem storage instead of a dev server. The test quiesces the signer and authority, dumps all three disposable databases, stops Vault before copying storage, and encrypts the coordinated checkpoint with AES-256-GCM. Its randomly generated recovery key stays separately in test memory. Corrupted ciphertext is rejected before restoration.

Restoration uses three new databases and a fresh Vault container. Every public-table row digest must match the source, including application ledger/idempotency records, disabled children, nonce/intent history and consumed approvals. The restored signer derives the same public identity, rejects duplicate business intent signing and changed approval messages, and retrieves the original committed signature. Both Transit key versions survive. Only disposable data is involved, broadcasting is simulated, and checkpoint files are removed with the test directory.

This drill validates logical restoration in the local Docker environment. It is not an offsite backup system, does not persist a real recovery key, and does not prove target-host durability. Filesystem Vault storage is a test fixture; select and verify the deployment storage separately. [Vault filesystem storage](https://developer.hashicorp.com/vault/docs/configuration/storage/filesystem), [Vault seal and unseal](https://developer.hashicorp.com/vault/docs/concepts/seal).

## Local crash and concurrency evidence

The default disposable integration additionally kills the actual Rust process with SIGKILL while PostgreSQL is paused before the response update commits. Both the nonce and business intent roll back; retrying the same grant succeeds once after restart. A Unix proxy drops the response after a successful commit, then kills the signer. Restart returns the exact recorded signature, while a new nonce for that business intent is rejected. These scenarios neither broadcast nor alter a production binary to inject failures.

Two separate Rust processes then share the restored signer database: 16 identical concurrent requests return the same signature; 12 grants with competing nonces for one intent produce exactly one winner. Twelve concurrent independent-authority requests return one capability, which both signer processes replay consistently. These are concurrency regressions, not capacity benchmarks or proof of power-loss durability.

## Local Vault Agent evidence

The disposable test runs a real Vault Agent using AppRole and a mode-0600 token sink under the caller UID. A six-second periodic token remains valid after 8.5 seconds without changing identity, demonstrating renewal past its initial TTL. Revoking it causes Agent to authenticate again and replace the sink token; the running Rust signer derives the same public identity with the new token without a signer restart. With Agent stopped, a revoked token rejects derivation. A stopped or sealed persistent Vault also rejects derivation; unsealing after restart restores operation. No token or unseal share is logged or committed.

The fixture uses explicit lookup-self and renew-self permissions with no default policy. Deployment AppRole policy must permit the equivalent Agent operations. This verifies renewal and reauthentication locally; host TLS trust, SecretID distribution, retention and alert delivery still require deployment validation. [Vault Agent AppRole](https://developer.hashicorp.com/vault/docs/agent-and-proxy/autoauth/methods/approle), [periodic tokens](https://developer.hashicorp.com/vault/docs/concepts/tokens).

## Constrained local custody load

After building the Rust debug binaries, run `npm run test:custody:constrained` on Linux/WSL with Docker. The source repository is mounted read-only. The runner and both signer processes share one CPU/1 GiB; PostgreSQL is limited to 0.5 CPU/768 MiB; Vault to 0.4 CPU/512 MiB; Agent to 0.1 CPU/128 MiB. With the original Vault stopped before its restored replacement starts, the active fixture totals at most 2 CPUs and 2432 MiB of configured memory. Docker's daemon, host cache, API and dashboard are outside that budget. Cgroup limits are asserted in the runner. Test fixture labels allow scoped cleanup after failure. The Docker socket is exposed only to this trusted test harness, not application services.

A local 200-signature run at concurrency 8 completed in 4095 ms (48.84 operations/second; p50 177 ms, p95 191 ms, p99 196 ms), with all 200 unique business intents durably recorded and no broadcasts. Coordinated recovery, both crash boundaries, two-process races and Agent renewal also passed in the constrained environment. This is a short local regression benchmark with debug binaries, not an API capacity target, endurance result or VPS performance guarantee. CI runs the same constrained regression and prints measurements for that runner.

## Local OS identity isolation evidence

The standard disposable integration starts real signer and authority processes under separate Linux UIDs 1101 and 1102 in a dedicated container. A third process, UID 1103, acts as the API and connects through group-restricted Unix sockets using only transport tokens. It obtains an independent derive grant and verifies the Rust-derived public key. The API is denied reads of the authority private key, authority database configuration, signer database configuration, Vault token, and signer process environment. An unrelated UID 1104 cannot connect to the signer socket; an API request with a wrong transport token is rejected. Role secrets are mode 0600 in mode-0700 directories. The test explicitly sets group permissions after creation so umask cannot remove required socket-directory access.

The test-only container supervisor starts as root solely to assign UIDs and stop fixtures; the tested services run unprivileged. Its temporary database uses trust authentication, so this checks OS file/socket boundaries, not production PostgreSQL authentication or protection against a compromised host root. Production systemd, database identity mappings and actual-host isolation still require verification.

## Local HTTP custody evidence

The disposable integration also starts a real loopback HTTP server backed by the restored application database. It provisions a restricted tenant login and signed RLS context, then exercises real tenant API credentials and real dashboard password/session records. Seventeen HTTP requests verify wrong-password rejection, partner-key rejection on dashboard routes, viewer mutation denial, CSRF enforcement, tenant scope checks, cross-tenant wallet denial, remote root reservation/provisioning/child derivation, rejection of remote phrase recovery, safe custody metadata listing, credential revocation and logout invalidation. Independent approvals, authority socket and Rust signer are real. Local encryption/decryption callbacks throw if invoked.

This covers the backend HTTP/session contract, not an interactive browser session, frontend rendering, reverse-proxy HTTPS or production cookie/domain configuration. The constrained regression runs the same HTTP scenario in its runner budget.

## Authenticated custody monitoring

Remote mode now wires two authenticated `health-v1` Unix probes into application readiness. The signer checks its database and wraps/unwraps a disposable random challenge through Vault Transit without touching wallets, requests or intent histories. The authority checks its database, Devnet genesis and a current RPC slot. Probes require the corresponding transport token, return only a ready boolean and reject unknown fields. A missing probe or dependency failure makes `/health/ready` return 503 with coarse signer/authority status, while liveness remains independent.

Authenticated `/metrics` scrapes refresh readiness and export `blackchin_custody_up{component="signer|authority"}` without secrets or wallet identifiers. Probe clients bound time and response size. Scrape at a modest interval such as 30 seconds; do not expose metrics outside the trusted monitoring network. Restrict public access to readiness at the reverse proxy as appropriate. Both security services must be upgraded with the application; old versions fail readiness closed.

`prometheus-custody.rules.yml` alerts after one minute of a failed dependency and after five minutes of missing metrics. `prometheus-custody.test.yml` verifies the hold period, healthy state and missing-series behavior with official promtool. The tests pass locally and run in CI. Real PostgreSQL/Vault stops and wrong transport tokens are also exercised in the integration. These are tested alert rules and emitted signals; deploying Prometheus/Alertmanager and verifying notification delivery to the operator remain deployment tasks.

## Synthetic HD migration rehearsal

The disposable integration stages the public BIP39 regression fixture from the offline converter in an inactive restored signer root. Application legacy custody is disabled first. A forced application transaction failure must roll back all custody metadata and preserve every original encrypted field. Independent activation grants then permit derivation of both fixture children; both public addresses must match the original snapshot before the application switches to remote custody.

The rollback rehearsal independently disables Rust signing before explicitly restoring the encrypted legacy metadata in disabled state. Both post-rollback derive and the initially inactive root are rejected. No automatic local fallback is enabled and no real wallet or source database is touched. This validates a synthetic HD cutover sequence and its transaction rollback, not a production migration/import command, standalone keypair migration or a complete ownership-inventory audit.

## Browser integration command

The optional `RUN_CUSTODY_BROWSER=1 RUN_SIGNER_INTEGRATION=1 node --test test/signer-integration.test.js` starts the real backend on loopback port 3000 and the built production frontend on port 3001. Build the dashboard with `BLACKCHIN_API_URL=http://127.0.0.1:3000`, and install Chromium using the pinned dashboard Playwright dependency first. CI prepares these dependencies and runs the browser scenario. It uses real disposable PostgreSQL, independent authority and Rust signer rather than a mocked API.

The browser requests a new fixture root through the dashboard; a separate test control-plane callback verifies the stored tenant, label and provisioning state before approving it. Only that synthetic tenant-42 root is eligible. The browser then provisions it, checks remote custody, Persian RTL and the mobile navigation. No money is sent. Screenshots are optional through `CUSTODY_BROWSER_ARTIFACT_DIR`; passwords and session tokens are excluded from logs and no browser traces are recorded. The standard and constrained tests keep this browser option off.

## HD hierarchy and authority-key rotation regression

The disposable scenario now creates one remote HD root, allocates five children and then two more children. It asserts seven distinct public addresses, consecutive indices 0 through 6, the same parent identity, and persisted next index 7. Root provisioning returns the address at child index 0; the root itself is a derivation namespace, not a separate on-chain account. After restoration, every enabled child must retain its address and the disabled child must still reject derivation.

A coordinated rotation regression stops both security services and replaces the authority private key and trusted signer public key while retaining both databases and Vault material. Old signed capabilities are rejected even when previously committed or still unexpired. The authority now checks stored capability signatures against its current key: a read-only derive capability may be reissued, but a consumed financial capability must fail closed and is never reissued. Fresh independent lookup approval recovers an existing wallet signature under the new authority key, while a new nonce cannot sign the same committed intent again. Pending financial approvals remain consumed and require operator reconciliation. The test sends no transactions. This covers local coordinated process replacement, not automated key distribution or host compromise recovery.

## Sustained local load command

`CUSTODY_LOAD_SECONDS=300 npm run test:custody:constrained` runs signing at concurrency 8 for at least five minutes and at least 200 operations. The duration is bounded to 0 through 900 seconds. Every completed operation must have one durable business intent; any failed operation fails the test. Thirty-second progress and cgroup memory samples supplement latency/throughput measurements. CI uses the five-minute duration. This is a bounded soak regression, not a multi-day endurance or production capacity claim.

The first extended run exposed a test-harness backpressure defect: captured Rust audit-output pipes were not drained, eventually blocking the signer at the pipe buffer limit. Both test signer processes now continuously drain those pipes. Production audit emission is unchanged; deployed journal/log consumers must also continue draining output. The failed run was retained in CI history rather than counted as a successful soak test.

## API and tenant webhook activation

`remote-devnet.env.example` is an explicit opt-in runtime profile with remote signing, deposit scanning/reconciliation, withdrawal reconciliation and webhook delivery enabled. Supply dedicated database credentials and tokens in a private file, then load it with Node's `--env-file`. It is not loaded automatically and the repository does not modify your current `.env` or primary database. Existing migrations, restricted roles, tenant context secret and both independent security services must be provisioned first.

Register each tenant destination and event types on the dashboard Webhooks page; signing secrets are generated and shown once. No global webhook endpoint is needed. The authenticated `GET /api/v1/dashboard/webhooks/status` and the Webhooks page report the actual running delivery worker. Registering a destination alone does not start a disabled worker.

The disposable integration registers a destination through the authenticated management API, rejects viewer registration, verifies that endpoint listings omit secrets, and delivers previously produced wallet/deposit/withdrawal events to a real loopback HTTP receiver. The test transport maps a validated public HTTPS URL to that local receiver; it does not claim a production TLS handshake. Receiver HMAC verification, a deliberate HTTP 503, retry with the same event ID and no resending of delivered events are asserted. Production HTTPS/SSRF validation is unchanged. Delivery to an operator's actual endpoint remains to be verified after configuration in the panel.
