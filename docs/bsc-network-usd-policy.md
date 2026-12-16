# One BSC policy per tenant

In `network-usd` mode, Security has one BSC policy per tenant, covering native
BNB and every supported token. The form contains a maximum USD amount per
withdrawal, combined daily USD limit, maximum gas fee in BNB, enabled/frozen
controls, and fresh administrator MFA. It has no token policy selector.

The API looks up USD prices using the BSC contract address. Native BNB uses the
canonical WBNB price. CoinGecko quotes are cached for at most 60 seconds and
must have an update timestamp within 5 minutes. Missing, stale, rejected or
invalid quotes block the request. Stablecoins are not assumed to be worth $1.
Prices do not imply support for transfer-tax/rebase mechanics; existing outgoing
restrictions, including FLOKI/BabyDoge, remain enforced.

USD is reserved at request admission using integer microdollars, rounding up.
That valuation stays fixed for quota accounting and is included in the immutable
signing context. Gas is excluded from the USD budget and has its own BNB cap.
Daily windows use UTC. Pending and uncertain signed requests stay reserved across
day boundaries. Failed/rejected requests stop consuming the amount budget;
idempotent replays do not create a second reservation. Completed requests count
in their applicable daily window. Changing limits freezes the policy until an
explicit fresh-MFA operation unfreezes it.

An advisory lock shared by every asset serializes reservations and policy edits.
The worker checks the network policy and persisted USD reservation before signing,
holding the same quota lock through the critical operation. Policy disablement,
freeze, tightened limits and reservation mismatches prevent a new signature.
Already signed transactions keep the existing reconciliation behavior.

Schema migration 2 is additive: `evm_network_policies` and immutable
`evm_usd_reservations`. Original migration checksums, old per-token policies and
financial evidence are preserved. API can insert reservations but cannot rewrite
them or edit policy. The private reviewer alone can insert/update network policy.

`scripts/apply-bsc-network-usd.py COMMIT RUNTIME_SHA UI_SHA --activate` installs the
verified isolated runtime and dashboard. Initial activation refuses unfinished
or same-day legacy withdrawals that lack USD valuation instead of resetting
quota history. It verifies the original schema checksum and migration checksum,
stops BSC API/worker and the private review service during handoff, applies the
new mode, verifies health, then installs UI. No policy is auto-enabled and no
payment is submitted. If a rollback would strand new USD reservations in legacy
mode, it leaves API/worker stopped for inspection and preserves USD enforcement.
Other networks retain their existing policy modes; Solana services, custody
keys and private identity credentials are not migrated.

After activation, choose Omidhub in BSC Security, configure the USD limits once,
then explicitly unfreeze with fresh MFA. Those limits cover existing tokens and
future supported imports without creating additional per-token policies.
