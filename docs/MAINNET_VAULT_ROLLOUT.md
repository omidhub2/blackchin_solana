# Mainnet rollout with Rust and Vault

This change adds code support for an isolated `mainnet-beta` profile. It does not
certify the existing VPS or migrate Devnet wallets into Mainnet. Real-funds
activation remains an operator-controlled deployment after the evidence below.
AWS Nitro is not used by this profile. Host root can inspect signer memory.

For production process installation, separate application runtime grants,
configuration templates and read-only preflight, follow
[MAINNET_PRODUCTION_DEPLOYMENT.md](MAINNET_PRODUCTION_DEPLOYMENT.md).

## Deployment order

1. Pause API mutations and all workers; preserve application, signer, authority,
   and Vault backups together, including all nonce/intent/approval history.
2. Apply application migrations 0021–0024 with the migration identity. Restart
   old webhook workers only after deploying the lease-aware code; mixed worker
   versions are unsupported. The migration recovers old `delivering` rows.
3. Build Rust (`cargo build --locked --manifest-path nitro/signer-server/Cargo.toml`).
   Apply `nitro/signer-server/migrate-network-profile.sql` only to an existing
   signer schema, with signer stopped. A fresh signer DB uses `schema.sql`.
4. First deploy on Devnet and run the full disposable CI integration suite plus
   the deployed wallet/deposit/withdrawal/webhook cycle. Rehearse lost responses,
   database outages, lifecycle retries and a coordinated backup restore.
5. Enroll each operator using `node scripts/enroll-dashboard-mfa.mjs /secure/enrollment.json`.
   The 0600 input file contains `email`, a 32-character uppercase base32 `secret`
   from the operator's authenticator, and a current six-digit `code`. Do not use
   argv/environment for the seed. Enrollment verifies a code, encrypts the seed
   with record-bound AAD, and revokes existing sessions. Remove the temporary
   input file securely. Login requires a new code after the enrollment time step.
6. Create separate Mainnet application/signer/authority databases, Vault instance
   or isolated namespace, Transit key, authority signing identity, credentials,
   secrets and service accounts. Do not restore Devnet roots into Mainnet. API
   and Signer startup reject mixed-network roots. Authority defaults to Devnet
   unless configured explicitly. Use the existing VPS identity bootstrap and
   restricted runtime roles; never run services as root or DB superuser.
7. Configure the profile below, independently approve provisioning and destination
   activation, keep withdrawal policies frozen, and verify authenticated readiness.
8. Under a reviewed withdrawal policy and an independently issued exact Authority
   approval, unfreeze only the test tenant and perform a deliberately sized transfer
   between operator-controlled Mainnet addresses. Record the amount, exact signature,
   finality, ledger, stable retry response and signed webhook receipt. Do not scale
   custody before the operator reviews this evidence and the restore rehearsal.

## Required configuration

API: `SOLANA_NETWORK=mainnet-beta`, `MAINNET_CUSTODY_ENABLED=true`,
`NODE_ENV=production`, `WALLET_SIGNING_MODE=remote`, `DASHBOARD_REQUIRE_MFA=true`,
`SOLANA_EXPECTED_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`,
an explicit HTTPS `SOLANA_RPC_URL`, restricted `TENANT_DATABASE_URL` and
`DEPOSIT_WORKER_DATABASE_URL`, and the configured Signer/Authority socket paths
and transport tokens. Set scanner, deposit reconciliation, withdrawal
reconciliation and webhook delivery flags to `true`. Never set
`DASHBOARD_COOKIE_SECURE=false`. TLS terminates at the reverse proxy.

Signer: `SIGNER_SOLANA_NETWORK=mainnet-beta`, `MAINNET_CUSTODY_ENABLED=true`,
`SIGNER_WORKERS=4` (1–16), isolated signer DB configuration and Vault Agent token
files (0600), socket path, transport token and pinned Authority public key.
The worker pool has a bounded 32-connection queue and one DB connection per worker.

Authority: `AUTHORITY_SOLANA_NETWORK=mainnet-beta`, `MAINNET_CUSTODY_ENABLED=true`,
independent HTTPS `AUTHORITY_SOLANA_RPC_URL`, separate approval DB/key/token files.
Authority checks canonical genesis, message semantics, blockhash and fee ceiling.
Do not give the API permission to write independent approval records.

## Recovery contracts

- Webhooks use expiring delivery leases. A reclaimed attempt has a new token;
  old workers cannot acknowledge it. Delivery remains at least once: recipients
  deduplicate using the event ID. Exhausted attempts become `discarded` and need
  reviewed operator replay.
- Successful withdrawal completion and its outbox event commit together.
  Finalized reconciliation also inserts its terminal event in the same commit.
- An uncertain remote signing attempt keeps the source wallet reserved. Public
  signing context is stored before contacting Authority. For response recovery,
  create an independent `lookup-intent` approval whose reference is
  `withdrawal-recovery:` plus SHA-256 of `<tenantId>:<idempotencyKey>`. Its context
  is the stored `signing_context` with `operation` changed to `lookup-intent`;
  the old `approvalReference` and `messageSha256` are client metadata, not claims.
  Reconciliation verifies the existing signature and persists it, then queries
  the chain. It never signs a replacement or broadcasts a recovered transaction.
  If the signer never committed an intent, retain the hold until an operator
  establishes that fact and follows a separately reviewed release procedure.
- Interrupted lifecycle changes keep the local wallet disabled and a pending
  `custody_operations` row. Retry the same target state. Independent lifecycle approvals must contain a
  positive, monotonically increasing `lifecycleVersion` per root/child on Mainnet.
  The signer rejects older revisions, so reissuing an old activation cannot undo
  a newer freeze. A replacement approval can resume the same pending target.
  Authority can renew an identical non-payment capability. Conflicting requests
  are rejected. Do not delete pending rows as a retry mechanism.
- Account batches reserve indexes durably, release SQL locks before remote
  derivation and resume a pending batch when retried with the same count.
  Completed insertions/events are one commit. Never rewind the index counter
  after a signer-side derivation.
- Disabled/archived provisioned addresses remain monitored for incoming SOL.
  `credited` is a legacy name for chain finality; it does not credit a partner's
  customer accounting. Partners own that decision. Scanner metadata includes
  `accountingCreditApplied=false`.

## Release evidence

Keep actual deployed commit, migration status, service identities, DB privilege
checks, TLS/MFA checks, Vault audit configuration and renewal, clock sync,
monitoring alerts, Devnet cycle, crash tests, coordinated restore results, and
Mainnet controlled-transfer evidence. A green unit test or health check is not
this evidence. No VPS or Mainnet transfer is performed by the code changes alone.
