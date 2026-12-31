> Superseded: administration now lives in `apps/management-web` on its own origin with independent staff identities. Do not use the legacy embedded installer. See `apps/management-web/README.md` and `infra/customer-web/deploy-management.py`.

# Exchange administration

URL: `/exchange/admin` (production). Uses the independent Exchange account cookie.
Every endpoint requires an active account, an MFA-verified session and active DB-backed staff membership. Writes also inherit exact Origin, JSON content type, CSRF and rate controls. Staff permissions are assigned by a root operator, never signup or matching a Wallet email.

- Administrator: customer directory, mapped-address balances, ticket replies, review decisions, audit and session revocation.
- Support: customer directory, mapped balances and tickets; cannot approve identity or read security audit.
- Auditor: read only; mutations rejected.

Balances are live core balances of Exchange-owned customer address mappings only. They are not the HD total or a trading ledger balance. Failed RPC amounts remain unknown. This application does not enable withdrawals, matching, banking or wallet key export.

Tickets use transactional row locks, version checking, request-key deduplication and immutable audit records. Customer sessions can be revoked without modifying keys or funds. Admin API has no user-delete, MFA-disable, password-reset or financial-policy-bypass endpoint.

Customers with MFA can submit an identity form and one JPG/PNG document (up to 1 MB). Evidence is encrypted using the established AES-GCM cipher and user-bound AAD. Only administrators can decrypt evidence; access and versioned decisions are audited. Review is manual; there is no government identity-provider check or automated verification. Rejected applications may be resubmitted; pending or approved evidence cannot be overwritten. Financial requests currently cover actual Child allocations only; withdrawals and exchange orders remain disabled.

Deployment: build the staged Linux frontend, then run `infra/customer-web/activate-exchange-admin.py SOURCE --admin-email EXISTING_EXCHANGE_EMAIL` for a check. Add `--activate` for installation. The named account must already exist in the independent Exchange database with Authenticator enrolled. No Wallet identities are imported. Additive DB tables and grants are installed; only Exchange API/UI are restarted. Prior runtime paths are retained and restored on readiness failure. Additive schema/audit/membership records are retained after rollback for inspection.

Validation: `node --test services/exchange/test/admin.test.mjs`, Exchange TypeScript check and production build. A real PostgreSQL integration run is still required before describing database concurrency as production-tested.
