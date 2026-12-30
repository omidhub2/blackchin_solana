# Independent Exchange with existing core HD roots

Exchange stores users, sessions and user-to-Child mappings in blackchin_exchange. Wallet keeps its own database. Reused authentication source has its own Exchange cookie and API namespace; it never reads wallet user rows.

Exchange uses a new dedicated tenant API credential for the existing wallet tenant ID. Deployment reads that tenant ID from protected configuration, issues an audited credential through the core repository, and stores it only in /etc/blackchin-exchange/api.json. No wallet API key, seed or user account is copied.

Exchange does not expose HD creation. Only a configured active HD in the existing tenant can supply a Child. Each customer gets at most one mapped Child per network. Core assigns the index. Uncertain responses are held without another POST or an index guess. SQL constraints prevent assigning the same core Child to two customers.

prepare-exchange.py creates the independent database, restricted runtime role and encrypted-MFA configuration. It verifies the core tenant API, selects roots only when exactly one eligible root exists, and starts the account API on loopback port 3152. Multiple roots require an explicit operator choice. No HD is created to resolve ambiguity.

deploy-exchange.py runs that preparation and then activates /site, /exchange and /api/exchange on the existing HTTPS customer origin. It preserves the wallet root and operator dashboard routes. No local test users or wallet accounts are migrated.

Withdrawals, exchange matching, Toman banking and order execution are not activated by this deployment. Customer registration/MFA and existing-HD Child allocation are the implemented scope. No payment or Child is submitted as a deployment health check.

## Automatic deposit addresses

The Exchange wallet has no manual Add Child control. Deposit reuses the customer's mapped address or calls `POST /api/exchange/deposits/address` to allocate one Child beneath the configured existing HD. An active, MFA-verified session and CSRF validation are required. The server grants this operation internally; a request body cannot bypass MFA. Concurrent calls share the original allocation request, and polling resolves its assigned address without another creation POST.

After staging and building the Linux artifacts, run `sudo python3 STAGING/infra/customer-web/update-deposit.py STAGING`. This retains previous releases and restores runtime paths if activation checks fail. It does not create an HD, Child or payment during deployment.

Current scaling limitation: EVM, TRON and TON allocation resolution reads the core accounts list, currently capped at 500 entries per root. Roots approaching that size require a targeted or paginated core account lookup before onboarding more customers. An unresolved allocation remains pending rather than guessing an address or issuing another creation request. Solana uses a targeted account-index lookup.

## Dedicated customer pages

Deposit and withdrawal have separate network-scoped pages. Deposit allocation is requested explicitly and displays the owned address inline. Quick trade displays indicative live market conversions, expires stale quotes after 15 seconds, and does not submit orders. Profile and security show actual account/MFA state; KYC is an in-memory preview with no document upload, persistence or approval claim. Referral uses artwork from the main site and can share the public site URL; attribution, commission calculations and reward payouts are not connected.

Build the staged Exchange and activate with `sudo python3 STAGING/infra/customer-web/update-pages.py STAGING`. This includes the automatic deposit runtime update, copies the referral artwork/public assets, preserves existing data and rolls runtime paths back if readiness or HTTPS probes fail. Banking, trading execution and withdrawals remain disabled. Run `node scripts/verify-customer-pages.mjs` in `apps/exchange-web` against the local production server on port 3114 for the mocked desktop/mobile journey checks.

## Exchange overview

The customer overview follows the core dashboard hierarchy: summary metrics, quick operations, asset distribution, account/data status and market rows. Every financial figure is scoped to the user's selected-network address. Toman valuation uses fresh market rates and is explicitly indicative; missing rates and unreadable balances produce a partial estimate or an unavailable value, never an assumed zero. The chart represents only priced holdings. There is no invented performance series or historical transaction count. Current-session request state is separate from network confirmation and account history.

Manual refresh reloads balances as well as wallet metadata. The overview creates no wallet or transaction. `node scripts/verify-overview.mjs` exercises valuation, privacy, refresh, network isolation, provider failures and mobile/light layouts against a mocked API on port 3114. Activate only the Exchange UI with `sudo python3 STAGING/infra/customer-web/update-overview.py STAGING`; this preserves API, site, wallet, databases, keys and financial policies.

## Account-wide customer support

Profile/KYC, security and help do not render a network picker or request network-scoped balances/markets. Customer support uses separate `exchange_support_tickets` and `exchange_support_messages` tables in the independent Exchange database. Logged-in customers can create, read, reply, close and reopen only their own tickets. Support remains accessible before MFA enrollment; financial APIs keep their MFA guards. Creation and message retries use idempotency keys; row locking and versions prevent lost concurrent updates. Lists and conversations use bounded cursor pagination. Browser messages render as text, not HTML.

Activate with `sudo python3 STAGING/infra/customer-web/update-support.py STAGING`. The additive `support_v1` migration is checksummed, runtime gets no schema-creation privilege, and customer message rows cannot be changed/deleted through the support API. Backend/web paths roll back on failed health checks; additive ticket storage is retained. Core, Wallet, site, custody keys and financial policies are preserved. Fresh installs also apply this migration via `prepare-exchange.py`. The local account launcher enables the same support adapter without connecting custody.

The operator reply console, file uploads, email delivery and a response-time guarantee are not configured. Tickets are persisted and customer conversations work; the UI explicitly states the operator-console limitation. Validate ownership, CSRF, idempotency and concurrent updates using `services/exchange/test/support.test.mjs` against the dedicated local PostgreSQL test DB; use `node scripts/verify-support.mjs` for the mocked desktop/mobile customer journey on port 3114.
