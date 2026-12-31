# Independent Walwel management

This is a standalone Next.js application, not a customer Exchange page.

- Production origin: `https://91.239.211.189:9444`.
- UI listener: loopback `3120`; API listener: loopback `3162`.
- Identity database: `blackchin_management`, restricted role `management_auth`.
- Staff passwords, MFA secrets, sessions and cookie namespace are independent of both Exchange and Wallet. Public staff signup is disabled.
- Customer operations read Exchange's independent database; custody balances are fetched from its configured core tenant. No Wallet users or credentials are imported.
- Role changes and password resets require a trusted server operator. First staff password is entered interactively on the VPS, then a fresh staff Authenticator is enrolled.

Implemented: customer directory, customer-mapped balances, bounded native treasury balances, bounded custody transfer history, address requests, ticket conversation/replies, encrypted identity evidence/manual review, customer session revocation, real 14-day customer/address/ticket analytics, staff audit, referral-rule editing and commission ledger reporting.

Commission storage uses integer basis points and integer atomic fee amounts. A unique finalized trade reference prevents double accrual; calculation rounds down `trading_fee_atomic * commission_bps / 10000`. **No trade ingestion or settlement is enabled.** Existing Exchange matching, banking, customer referral attribution and payouts are not connected. The corresponding screens explicitly disclose this; there are no fabricated trades, financial totals or paid commissions. Commission rules do not themselves credit a user.

Treasury is separate from customer credit. Native-coin balances are at most 20 accounts per configured HD; no USD aggregation is performed. Custody histories are bounded by the core's listing APIs and are not a complete accounting ledger. Root IDs, customer mappings, seeds, balances and transfer policies are preserved.

Build: `npm run build --prefix apps/management-web`. Backend tests: `node --test services/exchange/test/admin.test.mjs services/exchange/test/management.test.mjs`.

Deployment: build both management and Exchange on Linux, then run `infra/customer-web/deploy-management.py SOURCE --admin-email EMAIL --activate`. It provisions independent staff storage and HTTPS origin, removes legacy customer-app admin endpoints, and retains customer KYC routes. Requires sudo. Never send the staff password, MFA code or Vault key in chat.
