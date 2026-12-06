# Mainnet readiness review

Review date: 2026-12-06. Source baseline: `15e4549755edd797c82fd24e4031b527a6604960`.

## Decision

**Do not switch the current remote-custody deployment to Mainnet yet.**
The API connection adapter supports `mainnet-beta`, but four independent
custody checks intentionally restrict the current deployment to Devnet:

| Component | Current restriction | Source |
| --- | --- | --- |
| Tenant HD creation | Rejects any remote-custody network other than devnet | `src/core/tenant-wallets/tenant-wallet.service.js` |
| Independent Authority | Context network must be devnet; transfer verification uses a fixed Devnet genesis hash | `src/infrastructure/security/authority-service.js` |
| Rust Signer | Rejects grants whose network is not devnet | `nitro/signer-server/src/main.rs` |
| Signer database | CHECK constraint requires signer_roots.network = devnet | `nitro/signer-server/schema.sql` |

Changing only SOLANA_NETWORK or removing only one guard is insufficient.
Retain these guards until a coordinated implementation has independent
network configuration, verified RPC cluster identity, explicit database
migrations, and tests that reject mismatched network/grant/RPC combinations.

## Checks performed in this review

| Check | Result | Boundary |
| --- | --- | --- |
| npm run test:unit | 138 passed, 0 failed | Injected test dependencies, not live VPS |
| Offline backend tests across 48 test files | 324 passed, 0 failed, 0 skipped | Excludes live PostgreSQL, Vault, signer integration and Unix-socket probe tests |
| Tenant wallet/withdrawal API tests | 18 passed | Part of the 324; not an additional count |
| Frontend typecheck | Passed | TypeScript only |
| Frontend production build | Passed | Does not establish production runtime readiness |
| npm audit --omit=dev, backend and frontend | 0 reported vulnerabilities at review time | Dependency advisory snapshot, not a security audit |
| Rust / disposable PostgreSQL + Vault integration | Not run here | Cargo/Docker unavailable in this execution environment |
| Live Devnet wallet/transfer/webhook cycle | Not run in this review | Requires the actual VPS and controlled test funds |
| Mainnet broadcast | Not attempted | Current custody components intentionally reject it |

An initial bare `npm test` was not green: it discovered live-database tests
without database configuration, hit local Unix-socket EPERM restrictions,
and exposed stale authentication fixtures. These results are not counted as
successful integration checks. The two Tenant API fixture rows now include
`database_now`, matching the authentication query's required database
timestamp. Production authentication was not weakened.

## Reproducible offline checks

Run in a disposable checkout, with test-only environment values and no live
database credentials. The dummy URL below must remain unreachable.

```bash
ENCRYPTION_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused \
npm run test:unit

npm run typecheck --prefix apps/wallet-web
npm run build --prefix apps/wallet-web
```

The wider 324-test run used the top-level `test/*.test.js` files except:
`*.integration.test.js`, `wallet-storage.test.js`, `custody-probe.test.js`,
`signer-integration.test.js`, and `vault-transit-live.test.js`.
Do not run bare npm test against the operational application database as a
substitute for a disposable database integration environment.

## Required VPS / Devnet evidence before proceeding

1. Verify the deployed Git commit, all application migrations, network
   identity and readiness including authenticated Signer/Authority checks.
2. Run Rust tests and build all signer-server binaries, then run the
   disposable signer integration test with Docker. This is separate from
   transferring live Devnet SOL through the deployed API.
3. Use a dedicated test Tenant and credential with the required scopes.
   Create an HD wallet, independently authorize provisioning in Authority,
   provision it, derive child 0 and child 1, and verify unique addresses.
   Register an eligible child as the hot wallet.
4. Fund only the selected Devnet child, verify its balance, one deposit
   ledger entry and signed webhook delivery to a controlled HTTPS receiver.
5. Configure a withdrawal policy and independently activated destination.
   Estimate, obtain an exact one-time approval, submit with a stable
   idempotency key and verify the resulting on-chain transaction.
6. Retry the identical intent: verify no second payment. Change the amount
   with the same key: verify rejection. Exercise simultaneous withdrawals
   from the same source and withdrawal/sweep overlap in the disposable test
   environment: verify one permitted active operation.
7. Interrupt API, signer, database and RPC at the tested crash boundaries.
   Verify persisted signatures, locked ambiguous intents and reconciliation
   to a terminal state without duplicate payment.
8. Restore coordinated application/signer/authority/Vault backups and
   verify wallet identity, replay behavior and secret isolation.
9. Verify host time synchronization, HTTPS, secure dashboard cookies,
   service supervision, secret rotation, monitoring and recovery ownership.
   A healthy public readiness probe does not establish all of these.

## Mainnet deployment design prerequisites

Create an isolated Mainnet profile with separate credentials, policy state,
databases and operational monitoring. Do not relabel existing Devnet wallets
as Mainnet: encrypted AAD, independent approvals and network identity are
bound to the original network. Mainnet is a new, explicit provisioning flow.

When network support is implemented and validated, start with a controlled,
explicitly sized transfer between operator-owned addresses. Record the
actual production RPC identity, approval and transaction outcome. Never
infer Mainnet readiness from mocked tests or a Devnet health response.
