# Walwel and core release review, 2026-12-29

Decision: hold final release. This is a defensive code and operational review, not a penetration test or an independent custody audit.

## Release blockers

1. The TRON API, worker, signer and shared review service still resolve Axios 1.20.0 on the VPS. The TRON package override pins 1.23.0. Build fresh runtime dependencies from the lock file and verify all four effective module paths after controlled deployment. Do not edit shared dependencies in place. The regression and clean-install checks did not change production.
2. Seventeen integration tests were skipped. Run the PostgreSQL tests with isolated roles and databases, including RLS, ledger immutability, credential revocation, contention, outbox leases and recovery after broadcast. Use WALLET_TEST_DATABASE_URL for the legacy storage test. Never use live databases for this suite. Run the Vault and Unix socket tests with disposable identities and build/test both Rust signer crates. Cargo was unavailable on both checked hosts.
3. Walwel customer MFA deliberately uses separate authorization from corporate quotas and freeze. In particular, the SOL policy test covers customer transfers when the corporate policy is frozen. Do not rely on the corporate Freeze button to stop customer transfers. Verify the customer execution stop and pending-request handling in isolation before rollout.

## Evidence and limits

- npm test: 576 passed, 17 skipped, zero failures. The previous broad discovery included build copies and a webhook demo script. The demo failed to queue an event. The new command targets the tracked unit and integration test suites.
- npm run check:imports: 267 files, zero problems. Both Next.js projects passed type checking. Six Linux installer tests passed. No live transfer was initiated.
- Production dependency checks for the core, both web apps and three network service packages returned no known issues after the local change. No Rust dependency audit was completed. Local Node 24.18.0 is below TronWeb's supported 24.x minimum. Clean installation and import on VPS Node 24.22.3 succeeded in a temporary directory.
- Eleven systemd units were active. The core returned ready with no degraded checks and no reported signed withdrawal or webhook backlog. The Solana scanner reported 14 failed runs and reconciliation reported four, with zero consecutive failures at sampling time. Investigate recurrence. Active units do not establish per-network finality or deposit completeness.
- Pattern checks of tracked paths and selected secret formats found only fixture URLs. Git history, private configuration, backup restore, end-to-end live transfers and individual network cursor lag were not verified.
