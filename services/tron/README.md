# TRON Mainnet runtime

Independent TRON API, private signer, Authority review, worker and databases.
The shared dashboard has the same 16 Operations, Chain and Platform routes as
BNB/Ethereum, with TRON addresses, coin type 195 paths, TRX/SUN precision,
TRONSCAN links, TRC20 import and Energy/Bandwidth estimates.

## Deployment

Build on Linux as an unprivileged user with `bash scripts/build-tron-release.sh`
and `python3 scripts/build-dashboard-ui.py`. Use exact artifact hashes with:

```
sudo python3 scripts/deploy-tron-mainnet.py COMMIT RUNTIME_SHA UI_SHA --activate
```

Without `--activate` this only prints the plan. First activation asks for a
TronGrid production API key and a Vault administrator token on the VPS. Neither
belongs in chat, shell history, source control or a frontend environment file.
The administrator token is not persisted. A dedicated restricted AppRole/Agent
holds the TRON Transit identity; it cannot decrypt Solana or EVM roots.

Activation verifies source preservation, hashes, Chain genesis, USDT code and
decimals, log availability, original migration checksums and runtime health.
It preserves existing dashboard passwords/MFA and other network policies. It
creates no HD root, address or payment. TRON policies start absent/frozen. The
second administrator must configure a tenant's USD limit, maximum fee in TRX,
approved destination and explicit unfreeze before any outgoing transfer.

Initial assets: native TRX and official Tether USDT TRC20, contract
`TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t` from
https://tether.to/en/supported-protocols/. Additional standard TRC20 contracts
can be inspected and imported in TRON > Network with fresh second-admin MFA.

## API

Existing scoped Tenant API credentials use `/api/v1/tenant/networks/tron-mainnet`:
`/health`, `/assets`, `/hd-wallets`, `/accounts`, `/accounts/:id/balance`,
`/hd-wallets/:rootId/accounts`, `/withdrawals/estimate`, `/withdrawals`,
`/withdrawals/:idempotencyKey`, `/deposits`, `/transactions` and `/webhooks`.
The tenant always comes from the authenticated credential. HD/Child setup uses
fresh `wallets:write` authorization and a private setup proof; transfers and
dashboard wallet creation retain independent review. An accepted payment
continues server-side after approval. Keep the same idempotency key on retry.

## Transaction behavior

Signed bytes and txID are persisted before broadcast. Retries send the same
transaction; only solidified canonical receipts settle a transfer. Incomplete
or unknown results retain source/USD reservations, including expired signed
transactions; a timeout alone never proves that money did not move. Unsigned
expired requests can be cancelled by the private signer with durable evidence.
The fee budget includes activation and conservative resource costs. Receipts
record actual fees even when execution fails.

Prices come from contract-scoped fresh USD quotes (native TRX uses CoinGecko's
TRON asset identity). A missing or stale quote rejects the request. Limits are
shared across assets per tenant/network and daily usage is counted in UTC.
Gas/resource fees are capped separately and do not consume the USD amount limit.

Native deposits cover direct TRX transfers; internal contract transfers and
TRC10 require separate adapters. Rebasing, transfer-tax and other nonstandard
token mechanics require dedicated support; metadata import is not proof of
those mechanics. Native TRX transfers have no EVM-style immutable gas-price cap;
resource-price changes between estimation and chain execution can change cost.
A TRC20 energy fee limit does not include Bandwidth fees. Resources are estimated
conservatively without assuming delegated energy stays available.

## Tests

`npm ci --ignore-scripts && npm test` exercises persistent HD/three-child setup,
private automatic setup proofs, second-admin MFA, exact transfer signing,
idempotency, same-byte continuation, canonical native/TRC20 deposits, reorg
quarantine, immutable evidence, split roles and signed retrying webhooks.
`test/postgres.test.mjs` additionally runs against a private temporary PostgreSQL
cluster when `TRON_TEST_SOCKET` is set; it refuses existing database targets.
`npm run check:mainnet` performs read-only public-provider checks, never payments.
Test keys/addresses are public fixtures and must never receive real funds.
