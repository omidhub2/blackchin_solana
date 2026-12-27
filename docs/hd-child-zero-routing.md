# HD Child 0 routing

On Solana, BNB Smart Chain, Ethereum, Polygon, TRON and TON, an HD account with an index greater than zero can send only to the active index-zero account of the same network, tenant and HD root. Another HD root's Child 0 is an external destination. Native coins and supported tokens follow the same rule.

Child 0 can send to other Children and external destinations, subject to the existing authentication, fee, asset and network checks. Standalone hot accounts retain their existing behavior. No address, private key, wallet balance or historical transaction is migrated or recreated.

Walwel requires the customer's Authenticator for every withdrawal, including Child 0. Corporate withdrawals retain independent second-administrator review. This routing rule does not replace either authentication path or activate any financial policy.

The destination is locked in the Walwel form for nonzero Children. Walwel prepare/confirm and core estimate/submit enforce it independently. EVM/TRON workers recheck unsigned requests, and EVM/TRON/TON private signers derive their own Child 0 destination from the existing root. Already-signed requests retain durable reconciliation; an old unsigned request with a forbidden destination cannot obtain a fresh signature and follows its existing expiry workflow.

## Deployment

Build a source archive containing the exact files returned by `scripts/activate-child-zero-routing.py:files` and `BASELINES.json` with the current source hash for each unit/file (null for an absent additive file). This is the same checked source-overlay format used by `activate-ton-fee-sponsor.py`.

Run `activate-child-zero-routing.py ARCHIVE SHA256` first. Use `sudo python3 ... ARCHIVE SHA256 --activate` to install after the baseline checks pass. The installer preserves existing service configurations, uses rollback on service/readiness failure and never submits a payment. Deploy the Walwel production UI with the existing `activate-walwel-cards.py` installer separately. No database migration or credential entry is required.

## Linked TON review directories

Some existing corporate review releases link `services/ton` to a separate TON release. An overlay must materialize that directory inside the new staged release before replacing any file. Otherwise, a file replacement traverses the link, changes the original TON release and can leave relative imports unresolved after rollback.

The installer now materializes trusted parent directory links, breaks leaf hardlinks, imports the TON review module under the actual review service identity before activation, and verifies both authenticated TON health and preservation of the previously listening review endpoints. `scripts/repair-ton-review-runtime.py` applies only the missing dependency and the existing execution module to an isolated review release. No database or wallet migration is involved.
