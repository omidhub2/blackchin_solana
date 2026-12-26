# TON Mainnet runtime — implementation checkpoint

**Not deployed and not ready for customer deposits or withdrawals.** This package
is separate from every running network. No production service or financial policy
has been changed. A catalog entry does not indicate an active runtime.

## Implemented and tested locally

- Mainnet address checksum/normalization and exact integer amounts (9 decimals).
- Wallet V5R1 with explicit Mainnet wallet ID. Deterministic hardened accounts at
  `m/44'/607'/0'/0'/index'`; encrypted server custody, not a browser wallet seed.
- Private capability-bound create/derive/sign operations, transactional replay,
  durable signed results, and atomic cancellation of expired unsigned intents.
- Native and Jetton message construction; Jetton wallet owner/master checks.
- Raw and TEP-467 normalized external-message hashes.
- Separate business, signer and Authority schemas, API transport and core routes.
- Per-tenant wallet ownership, zero-based HD children and single-account hot roots.
- One USD policy across enabled assets, UTC daily quota reservations and mandatory
  fresh, asset-bound price quotes. Policies start frozen/disabled.
- Corporate approval and dedicated Walwel user-MFA proof authorization. Issuing a
  signing capability requires a private live-credential check and TON preflight.
- Automatic withdrawal continuation. Signed data commits before a single broadcast
  attempt; uncertain delivery reconciles without creating another payment.
- Transactional event outbox and webhook endpoint/delivery schema.

Run `npm ci --ignore-scripts` and `npm test` here. PostgreSQL integration tests use
PGlite; RPC and broadcast tests use explicit fixtures. They do **not** establish
live provider behavior or end-to-end production readiness.

## Scanner, execution and shared interfaces

The scanner follows the previous-transaction chain of each registered native and
Jetton wallet. Indexed records are checked against archive BOCs and a pinned
Masterchain anchor. Deposits, cursors, seen messages and outbox events commit
atomically. History gaps quarantine the cursor; no history is skipped or reset.
Only registered wallet events are stored, not the entire blockchain.

Reconciliation checks the exact normalized external message and actual recipient
credit. A seqno increment alone never confirms a payment. Signed expiry is terminal
only after complete finalized source history proves absence beyond its deadline.
Rejection uses an Authority-signed cancellation and the private signer's transaction
lock. Fee emulation and independent fresh private USD valuation precede signing.
HTTPS notification delivery has encrypted secrets, signatures, SSRF/DNS pinning
and per-endpoint retry leases. Notification retries cannot repeat a payment.

Both core and Walwel use their existing shared network interfaces. TON has its own
API/review routes, hardened account paths, 9-digit native precision, Jetton master
addresses and transaction links. Walwel receive QR codes use non-bounceable friendly
addresses. Corporate review remains independent; Walwel customer transfers require
the customer's existing Authenticator proof. The initial catalog contains the native
coin and issuer-verified USDT; custom Jettons use existing administrator MFA import.
USD-limited transfers require a verified available market price for the selected asset.

## Build and activation

On Linux, build as the existing unprivileged repository owner:

```bash
bash scripts/build-ton-release.sh COMMIT
```

This archives the exact commit, installs locked dependencies, tests TON and builds
both Next.js interfaces. It does not check out another branch or change services.
Deploy the artifact with the SHA-256 printed by that build:

```bash
sudo python3 scripts/deploy-ton-mainnet.py ARTIFACT COMMIT SHA256 --activate
```

Missing provider and Vault administrator credentials are entered only in hidden
terminal prompts. Never put secrets in command arguments or chat. Installation
creates separate local databases/roles, dedicated transport key groups and a TON
Vault Transit/Agent identity. Existing effective API/private-review/Walwel runtimes
are preserved and only reviewed integration files are overlaid. Baseline mismatches
stop installation. Other network workers and scanner implementations are preserved.
Service overrides and HTTPS routing roll back if activation readiness fails.

The installer verifies Mainnet identity, token metadata, archive reads and indexer
freshness before activation. Financial policies remain unconfigured/frozen until
configured by the existing second administrator. No wallet, address or payment is
created by deployment. Offline tests/builds are not a live payment test, and the
provider key alone never enables a financial policy.

## Security boundaries

Use distinct business, signer, review and core-authorization keys. Transport binds
audience, TON network ID, method, path, body hash, nonce and expiry. The API derives
the tenant from the authenticated actor and never accepts a body tenant override.
Signer/Authority databases must not be readable by the business API. Only the
private identity service may consume administrator/customer MFA proofs.

Never delete a pending signed withdrawal or free its account reservation merely
because a timeout elapsed. Recover private signer evidence first, then reconcile
the exact message against finalized, complete recipient execution. An unsigned
intent may expire only after the signer atomically records its cancellation.

## Protocol references

- [TON API overview](https://docs.ton.org/api/overview)
- [TON Center indexed API schema](https://toncenter.com/api/v3/doc.json)
- [Jetton standard](https://docs.ton.org/contracts/standard/tokens/jettons/overview)
- [External message tracking and normalization](https://github.com/ton-connect/sdk/blob/main/guidelines/transaction-by-external-message.md)

The network ID is `ton-mainnet`, chain global ID `-239`. The native symbol is
`GRAM` according to the current [official TON site](https://ton.org/); protocol
identifiers, derivation paths and existing chain history do not depend on branding.
