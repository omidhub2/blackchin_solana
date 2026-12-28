# Walwel and core release review, 2026-12-29

Decision: hold final release. This is a defensive code and operational review, not a penetration test or an independent custody audit.

## Latest checkpoint, 2026-12-29

Release remains on hold. Polygon catch-up is now verified in production and continues automatically. Patched Rust signer binaries and TRON HTTP dependencies still require controlled production deployment. The sections below preserve earlier findings in chronological order; use this checkpoint for the current state.

| Area | Verified state | Evidence |
| --- | --- | --- |
| SSH | Key-only defaults persisted; direct root SSH disabled | Operator confirmation and fresh external key login succeeded |
| Firewall | UFW active, incoming and routed denied, outgoing allowed | Operator status and remote service check; TCP 22, 80, 443 and 9443 allowed for IPv4/IPv6 |
| Public web access | Core login and Walwel returned HTTPS 200 after firewall activation | External read-only checks; rollback timer inactive |
| Fail2ban | Active; sshd jail configuration test passed | Operator output showed two bans; remote systemd check confirmed active |
| Polygon runtime | Range scanner is the effective worker runtime; service active with zero automatic restarts at inspection | Direct systemctl WorkingDirectory and module-presence verification after correcting drop-in precedence |
| Polygon progress | Catch-up confirmed, not yet complete | Two operator-provided measurements below; workers healthy in both |

### Polygon production measurements

| Sample | Scanner height | Finalized height | Gap |
| --- | --- | --- | --- |
| First | 99,839,007 | 99,860,527 | 21,520 |
| Second | 99,839,457 | 99,860,578 | 21,121 |

The scanner advanced 450 blocks while finalized height advanced 51. The gap decreased by 399 blocks. The sample command included a 60-second pause plus diagnostic runtime; exact elapsed time was not recorded, so no completion time is claimed. Finality and continuity checks remain enabled, and no cursor reset was performed. Last reported worker ages were 8 seconds for custody/withdrawals and 11 seconds for scanner/webhooks. Continue monitoring until the scanner reaches the finalized head and maintains a small, stable processing lag. Finalized height already accounts for the confirmation rule. A successful worker heartbeat alone does not establish current deposits.

### Test evidence at this checkpoint

- Initial JS suite passed 576 tests with 17 environment-gated integration cases skipped. Those 17 cases subsequently passed in separate isolated runs. These are separate runs, not one all-green combined production test.
- Both locked Rust suites passed after dependency updates, with 12 core tests and one server test. Full disposable PostgreSQL/Vault/Unix socket signer integration also passed after the updates.
- Six emergency-stop regression cases passed for prepared Walwel sends across the six networks. This verifies blocking before dispatch, not cancellation of previously broadcast transactions.
- Windows combined rerun encountered memory exhaustion in 13 network suite files. A separate network run with reduced V8 worker count passed 95 tests, with its two PostgreSQL cases tested separately.
- Polygon candidate code passed eight scanner/RPC regression cases. Four scanner cases also passed with Polygon chain 137 and POL fixtures. Five installer tests passed, including effective-runtime mismatch rejection and systemd override ordering. These runs overlap in coverage and should not be added into one total.
- Earlier import checks covered 267 files; both Next.js projects passed type checking. No new build or transfer test was run for this documentation checkpoint.

### Remaining release work

1. Verify Polygon catches up and remains current, including recurrent RPC error monitoring.
2. Deploy and verify the patched Rust signer binary and TRON HTTP dependency tree on the actual service paths. Local dependency fixes do not update a running binary.
3. Verify encrypted independent backups and rehearse recovery of real backup material in isolation. Only a disposable database restore was tested so far.
4. Complete runtime/source parity and privileged access review. SSH event matching and limited history patterns cannot exclude compromise.
5. Review Nginx/API request limits and service monitoring before final release approval.

Code changes are on branch final. No payment, wallet creation or custody-key rotation was performed during this review. The unrelated local apps/wallet-web/next-env.d.ts modification is excluded from this checkpoint.

## Initial findings before follow-up

1. The TRON API, worker, signer and shared review service still resolve Axios 1.20.0 on the VPS. The TRON package override pins 1.23.0. Build fresh runtime dependencies from the lock file and verify all four effective module paths after controlled deployment. Do not edit shared dependencies in place. The regression and clean-install checks did not change production.
2. Seventeen integration tests were skipped. Run the PostgreSQL tests with isolated roles and databases, including RLS, ledger immutability, credential revocation, contention, outbox leases and recovery after broadcast. Use WALLET_TEST_DATABASE_URL for the legacy storage test. Never use live databases for this suite. Run the Vault and Unix socket tests with disposable identities and build/test both Rust signer crates. Cargo was unavailable on both checked hosts.
3. Walwel customer MFA deliberately uses separate authorization from corporate quotas and freeze. In particular, the SOL policy test covers customer transfers when the corporate policy is frozen. Do not rely on the corporate Freeze button to stop customer transfers. Verify the customer execution stop and pending-request handling in isolation before rollout.

## Evidence and limits

- npm test: 576 passed, 17 skipped, zero failures. The previous broad discovery included build copies and a webhook demo script. The demo failed to queue an event. The new command targets the tracked unit and integration test suites.
- npm run check:imports: 267 files, zero problems. Both Next.js projects passed type checking. Six Linux installer tests passed. No live transfer was initiated.
- Production dependency checks for the core, both web apps and three network service packages returned no known issues after the local change. No Rust dependency audit was completed. Local Node 24.18.0 is below TronWeb's supported 24.x minimum. Clean installation and import on VPS Node 24.22.3 succeeded in a temporary directory.
- Eleven systemd units were active. The core returned ready with no degraded checks and no reported signed withdrawal or webhook backlog. The Solana scanner reported 14 failed runs and reconciliation reported four, with zero consecutive failures at sampling time. Investigate recurrence. Active units do not establish per-network finality or deposit completeness.
- Pattern checks of tracked paths and selected secret formats found only fixture URLs. Git history, private configuration, backup restore, end-to-end live transfers and individual network cursor lag were not verified.

## Follow-up verification

The 17 initially skipped integration cases passed in separate runs. Temporary PostgreSQL databases covered tenant isolation, withdrawal guards, leases, recovery and simultaneous reservations. A throwaway core dump restored into a separate database with 32 tables. The Vault Transit and full Unix socket signer tests passed with disposable resources, including OS isolation and authorization after restart. Both locked Rust suites passed (12 + 1). The approval test now loads the review, collection and Walwel schemas and checks rejection of an ordinary admin before using the designated reviewer. Two stale network and destination fixtures were aligned with active rules.

Six additional tests check that disabling Walwel execution blocks confirmation of a prepared request before dispatch. This does not cancel accepted requests, broadcasts or background reconciliation. Do not retry transfers based only on a UI timeout.

### Production decision remains on hold

- SSH defaults permit root and password login. The seven-day journal recorded 56,663 password failures, zero accepted passwords, and 242 accepted key logins. Review key owners and sign-in sources against expected activity. Counts alone cannot exclude unauthorized access.
- UFW reported inactive. Inventory provider firewall, nftables, container publishing, SSH port and public ingress requirements before enforcing allow rules. Preserve console access. Only expose confirmed public services. Restrict management to trusted addresses or a VPN.
- The snapshot showed Polygon 21,608 blocks behind finalized, BSC 15 and Ethereum 0. TRON reported a lag of one. EVM executionReady only checks worker freshness and quarantine. Do not treat it as deposit completeness. Repeat scripts/release-defense-check.py as root. The 100-block review flag is an operational warning, not a financial finality threshold. Investigate sustained gaps without editing cursor positions.
- Ten local backup candidates, newest 43.6 hours, none world-readable. File extensions do not prove encryption or coverage. Verify independent encrypted offsite copies of all databases, custody and Vault recovery material with an isolated restore and independent key custody.
- TRON dependency archive verified against the pinned digest and four working directories. Activation requires a maintenance window, since it restarts the shared reviewer, TRON signer, API and worker. The installer uses read-only systemd mounts with automatic rollback on failed postchecks. Inspect the drop-ins when changing working directories. Retire the overrides after verifying new releases contain the patched dependency. No live activation was performed during this review.
- scripts/ssh-key-trial.py is for the blackchin sudo user. Keep the existing session and provider console available. Use --trial only after a fresh key login works. Confirm with --confirm from a second fresh key session with working sudo within five minutes. Otherwise leave the timer to roll back. The script was tested with simulated system calls only. Check actual SSH Match rules and service state afterward.
- Remaining work includes real backup recovery evidence, source-to-runtime parity, privileged access review and further monitoring. No live payment or intrusive testing was performed.

### Second sample and dependency follow-up

All 243 accepted SSH key events in the rolling sample matched the single currently authorized blackchin key. No accepted password or unmatched key appeared in that sample. This cannot identify the person using the key. Polygon advanced 270 blocks while finalized height advanced 428, increasing the gap to 21,766. Treat Polygon deposit reporting as delayed. BSC lag was 14 and Ethereum lag zero.

A limited Git history pattern check over 928 reachable commits returned no matches for selected private key headers, classic GitHub personal tokens or AWS access key IDs. This is not a comprehensive secret scan. The combined Windows JS run encountered process memory exhaustion. All 13 failed files were network suites. Running the network suites separately with reduced V8 worker count passed 95 tests with two gated PostgreSQL cases covered separately.

OSV access returned HTTP 403. A local comparison of both Cargo lockfiles with the public RustSec advisory database flagged RUSTSEC-2026-0620, -0649, -0650 and -0659. Updated ed25519-dalek to 3.0.0, curve25519-dalek to 5.1.1 and serde_json to 1.0.157. Rechecking 214 distinct registry name/version pairs against non-withdrawn entries and their patched/unaffected ranges with a semver-based comparison yielded no further matches. This was a targeted check, not cargo-audit. Both locked Rust suites and the full isolated signer integration test passed after the update. The VPS signer binary has not been replaced. Keep release on hold until a controlled deployment and verification of the effective signer binary and TRON runtime dependencies.

### Polygon scanner preparation

The active Polygon worker uses per-block token log reads and lacks the range scanner. Prepared a worker-only deployment with exact source baselines, a saved cursor provider preflight, protected configuration backup and rollback. RPC and config files are derived from the running Polygon version, retaining the existing transaction estimation and broadcast code. The replacement adds read pacing/retries and bounded log ranges. A job scans up to 100 blocks in 25-block windows. Three installer configuration tests and eight scanner/RPC tests passed. Four scanner cases also passed with Polygon chain 137 and native POL fixtures. Other service working directories are not switched. Activation still requires sudo and observed backlog reduction before marking deposits current.

Polygon rollout correction: initial progress checks were insufficient. The TON sponsorship systemd drop-in sorted after the range override, so the first reported activation still ran the previous worker code. The installer now places its override after the existing runtime overrides, checks the effective WorkingDirectory and migrates only the exact expected legacy range override. Rollback restores the prior legacy override. Five installer tests pass, including rejection of a shadowed WorkingDirectory. Effective deployment and backlog reduction still require verification.
