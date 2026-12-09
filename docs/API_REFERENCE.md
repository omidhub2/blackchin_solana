# API Reference — Current Tenant API

Customer wallet operations use tenant-scoped routes under `/api/v1/tenant/`.
Every request uses a tenant credential in `X-API-Key`; the tenant identity comes
from that credential, and each operation enforces its required scope. The
operator dashboard remains under `/api/v1/dashboard/` with its session-cookie
authentication.

Customer wallet operations use the tenant wallet, balance, deposit, transaction, and withdrawal endpoints below.
The system supports native SOL on Solana; tenant HD child accounts are the
source addresses for deposits and withdrawals.

Error envelope:

```json
{ "error": "INVALID_REQUEST", "message": "human readable" }
```

Common status codes: `400` validation, `401` missing/invalid credential,
`403` missing scope, `404` unknown resource, `409` conflict/idempotency,
`429` rate limited, `502`/`503` Solana RPC failure.

---

## Tenant API (authenticated partner credentials)

Tenant routes use `X-API-Key` and scopes. The tenant ID is taken only from the authenticated credential, never from the request body.

### `GET /api/v1/tenant/transactions?limit=&offset=&direction=`

Scope: `transactions:read`. Returns tenant-only ledger transactions, newest
first. Optional `direction` is `deposit` or `withdrawal`; the tenant filter is
always derived from the authenticated credential.

### `GET /api/v1/tenant/withdrawals?limit=&offset=`

Scope: `withdrawals:read`. Returns tenant-only withdrawal intent/history records, including `processing` intents awaiting reconciliation. `limit` 1–100 (default 20); `offset` defaults to 0.

### `GET /api/v1/tenant/withdrawals/:idempotencyKey`

Scope: `withdrawals:read`. Returns one tenant-owned withdrawal intent and its current status; a key owned by another tenant is indistinguishable from a missing key.

### `POST /api/v1/tenant/withdrawals/estimate`

Scope: `withdrawals:estimate`. Body: `{ "fromPublicKey", "toPublicKey", "amountSol" }`. Only active HD child wallets owned by the authenticated tenant are eligible. Returns a read-only fee/balance estimate; never signs or broadcasts.

### `POST /api/v1/tenant/withdrawal-approvals`

Scopes: `withdrawals:approve` and `withdrawals:submit` on the same
credential. Requires an `Idempotency-Key` header and body
`{ "fromPublicKey", "toPublicKey", "amountSol", "approvalReference", "expiresInSeconds?" }`.
The server derives tenant, credential and network from authenticated context.
The approval is one-time, bound to the exact request and expires within
60–900 seconds. Repeating the same issuer idempotency key and exact request
replays the same approval; reusing it for a different request is rejected.

### `POST /api/v1/tenant/withdrawals`

Scope: `withdrawals:submit`. Requires an `Idempotency-Key` header and body `{ "fromPublicKey", "toPublicKey", "amountSol", "approvalReference" }`. The approval reference must be verified by the configured tenant withdrawal policy. Submit is rate-limited to 10/min and estimate to 30/min per client IP. The service reserves the tenant-scoped idempotency key before policy authorization so a completed retry can replay without re-consuming its one-time approval. A denied authorization marks the reservation failed and never signs. Missing policy rows, disabled/frozen policies, invalid approvals, non-allowlisted destinations and exceeded limits all fail closed.

Tenant idempotency keys are unique per tenant; legacy `tenant_id IS NULL` keys retain their separate globally unique namespace. Signed transaction signatures are persisted before broadcast. Ambiguous outcomes remain processing for reconciliation and are never blindly rebroadcast. The tenant ledger insert and idempotency completion are committed atomically.

For a source wallet, the database allows only one processing withdrawal. A shared
per-wallet reservation check also prevents a withdrawal from overlapping an
active sweep (and prevents a sweep from starting during a withdrawal). A signed
or otherwise ambiguous operation keeps the wallet blocked until reconciliation
proves a terminal outcome. Keep `WITHDRAWAL_RECONCILIATION_ENABLED=true` in
remote-custody deployments; without that worker, ambiguous requests remain
blocked safely but require operator-led recovery.

Tenant standalone wallets are not enabled for withdrawal in this phase; use tenant HD child wallets only.

---

## Tenant HD wallet API

All routes require a tenant API credential and the listed scope. The tenant ID
is taken from the credential, never the body.

| Method | Path | Scope |
|---|---|---|
| `POST` | `/api/v1/tenant/hd-wallets` | `wallets:write` |
| `POST` | `/api/v1/tenant/hd-wallets/:id/provision` | `wallets:write` |
| `GET` | `/api/v1/tenant/hd-wallets/:id/balance` | `wallets:read` |
| `GET` | `/api/v1/tenant/hd-wallets/:id` | `wallets:read` |
| `PATCH` | `/api/v1/tenant/hd-wallets/:id` | `wallets:write` |
| `POST` | `/api/v1/tenant/hd-wallets/:id/accounts` | `addresses:write` |
| `GET` | `/api/v1/tenant/hd-wallets/:id/accounts` | `wallets:read` |
| `GET` | `/api/v1/tenant/hd-wallets/:id/accounts/:accountIndex` | `wallets:read` |
| `GET` | `/api/v1/tenant/wallets/:publicKey/balance` | `wallets:read` |
| `GET` | `/api/v1/tenant/hot-wallets` | `wallets:read` |
| `POST` | `/api/v1/tenant/hot-wallets` | `hot-wallets:manage` |
| `POST` | `/api/v1/tenant/hot-wallets/:publicKey/freeze` | `hot-wallets:manage` |
| `POST` | `/api/v1/tenant/hot-wallets/:publicKey/unfreeze` | `hot-wallets:manage` |
| `POST` | `/api/v1/tenant/hd-wallets/:id/recovery-phrase/consume` | `wallets:write` |
| `GET` | `/api/v1/tenant/transactions` | `transactions:read` |
| `GET` | `/api/v1/tenant/withdrawals` | `withdrawals:read` |
| `GET` | `/api/v1/tenant/withdrawals/:idempotencyKey` | `withdrawals:read` |
| `POST` | `/api/v1/tenant/withdrawals/estimate` | `withdrawals:estimate` |
| `POST` | `/api/v1/tenant/withdrawal-approvals` | `withdrawals:approve` + `withdrawals:submit` |
| `POST` | `/api/v1/tenant/withdrawals` | `withdrawals:submit` |
| `GET` | `/api/v1/tenant/webhooks` | `webhooks:read` |
| `POST` | `/api/v1/tenant/webhooks` | `webhooks:write` |
| `POST` | `/api/v1/tenant/webhooks/:id/rotate` | `webhooks:write` |
| `PATCH` | `/api/v1/tenant/webhooks/:id` | `webhooks:write` |
| `GET` | `/api/v1/tenant/deposits` | `deposits:read` |
| `GET` | `/api/v1/tenant/deposits/:signature` | `deposits:read` |
| `GET` | `/api/v1/tenant/monitoring/deposits` | `deposits:read` |

### Tenant webhook endpoints

`GET /api/v1/tenant/webhooks` requires `webhooks:read`. `POST
/api/v1/tenant/webhooks` requires `webhooks:write` and accepts
`{ "endpointUrl", "eventTypes" }`; the signing secret is returned once.
`POST /api/v1/tenant/webhooks/:id/rotate` rotates the secret, and
`PATCH /api/v1/tenant/webhooks/:id` accepts
`{ "status": "active" | "disabled" }`. All operations are tenant-isolated.

### Company wallet lifecycle

An HD root is a derivation and custody container; it has no on-chain Solana address of its own. Every deposit or transfer uses a Child account. To create a company treasury, create and provision an HD root, create its first Child (account index `0`), then register that Child as a hot wallet using `POST /api/v1/tenant/hot-wallets`. The Child public key is the address to share for receiving SOL.

Hot-wallet registration body: `{ "publicKey": "...", "label": "treasury", "maxSingleLamports": "50000000" }`. A zero single-transfer ceiling means no per-wallet ceiling; tenant withdrawal policy still applies. Freeze body: `{ "reason": "..." }`; unfreeze has an empty body. These routes affect only the authenticated tenant's own HD Children.

The company can read Child and HD aggregate balances, list detected deposits, estimate withdrawals, obtain an exact one-time approval, and submit with an idempotency key. Outgoing destinations must first be activated in the operator allowlist through independent approval. To send from a Child to company treasury, use the treasury Child's public key; an HD root itself is not an on-chain destination.

---

## Operator dashboard API

Base path: `/api/v1/dashboard`. Authentication uses the
`bc_dashboard_session` HTTP-only cookie. Mutating requests also require
`X-CSRF-Token` matching the session-bound token.

### Authentication

| Method | Path | Notes |
|---|---|---|
| `POST` | `/auth/login` | `{ email, password }`; sets session + CSRF cookies |
| `POST` | `/auth/logout` | Revokes the session |
| `GET` | `/auth/session` | Returns the operator, expiry and CSRF token |

### Read models

| Method | Path | Notes |
|---|---|---|
| `GET` | `/overview?range=24h\|7d\|30d` | Counters, series, service health, recent events, cursor |
| `GET` | `/wallets?type=hd\|child\|hot` | Wallet inventory |
| `GET` | `/addresses` | Address registry |
| `GET` | `/deposits` | Deposit evidence |
| `GET` | `/withdrawals` | Withdrawal intents |
| `GET` | `/transactions` | Unified transaction evidence |
| `GET` | `/activity` | Operational events |
| `GET` | `/webhooks` | Outbox delivery events |
| `GET` | `/webhooks/endpoints?tenantId=` | Tenant webhook endpoints |
| `GET` | `/credentials` | API credentials |
| `GET` | `/tenants` | Tenant list |
| `GET` | `/security` | Policies, credentials and hot wallets |
| `GET` | `/tenants/:tenantId/withdrawal-policy` | Tenant withdrawal policy; null means no policy and withdrawals are disabled |
| `GET` | `/tenants/:tenantId/withdrawal-destinations` | Tenant SOL withdrawal destination allowlist |
| `GET` | `/tenants/:tenantId/withdrawal-approvals` | Recent tenant approval records (maximum 100) |
| `GET` | `/network` | RPC probe, scanner cursors and asset scope |
| `GET` | `/stream` | SSE snapshot + operational event stream |

### Mutations (operator/admin)

| Method | Path | Notes |
|---|---|---|
| `POST` | `/tenants/:tenantId/hd-wallets` | Create a tenant HD root; recovery token returned once |
| `POST` | `/tenants/:tenantId/hd-wallets/:id/accounts` | Derive 1–50 child accounts |
| `PATCH` | `/tenants/:tenantId/hd-wallets/:id` | Update root status |
| `POST` | `/hot-wallets` | Register a tenant HD child as a hot wallet |
| `POST` | `/hot-wallets/:publicKey/freeze` | Freeze with a required reason |
| `POST` | `/hot-wallets/:publicKey/unfreeze` | Restore signing |
| `POST` | `/webhooks` | Create a tenant endpoint; secret returned once |
| `POST` | `/webhooks/:id/rotate` | Rotate the signing secret |
| `PATCH` | `/webhooks/:id` | Enable/disable an endpoint |
| `POST` | `/webhooks/events/:eventId/retry` | Replay a failed/discarded/delivered event |

### Mutations (admin only)

| Method | Path | Notes |
|---|---|---|
| `PUT` | `/tenants/:tenantId/withdrawal-policy` | Configure enablement and positive single/daily/weekly lamport + count limits; every policy edit freezes withdrawals and invalidates unused approvals |
| `POST` | `/tenants/:tenantId/withdrawal-policy/unfreeze` | Explicitly unfreeze an enabled policy; unused approvals are revoked first |
| `POST` | `/tenants/:tenantId/withdrawal-destinations` | Add a pending native-SOL destination |
| `POST` | `/tenants/:tenantId/withdrawal-destinations/:destinationId/activate` | Activate only with a different second admin than the creator |
| `POST` | `/tenants/:tenantId/withdrawal-destinations/:destinationId/reactivate` | Return a revoked destination to pending; invalidate unused withdrawal approvals. A different admin must activate it again |
| `POST` | `/tenants/:tenantId/withdrawal-destinations/:destinationId/revoke` | Revoke a pending or active destination |
| `POST` | `/tenants/:tenantId/withdrawal-approvals` | Issue a one-time approval bound to active tenant credential, HD child wallet, active destination, network and exact lamport amount; expires within 15 minutes |
| `POST` | `/tenants/:tenantId/withdrawal-approvals/:approvalReference/revoke` | Revoke an unused approval |
| `POST` | `/tenants/:tenantId/credentials` | Issue a scoped tenant API key; returned once |
| `POST` | `/credentials/:credentialId/revoke` | Revoke an active credential |

Operators may emergency-freeze a tenant policy with
`POST /tenants/:tenantId/withdrawal-policy/freeze`; only admins may unfreeze
or issue/revoke approvals. All dashboard mutations require the session-bound
CSRF token. Policy limits must be positive; zero is not treated as unlimited.
Velocity is serialized per tenant under a policy-row lock and counted in UTC.

### SSE protocol

See `REALTIME_DASHBOARD.md`. The stream emits `snapshot`, `operational`,
`stream_error` events and heartbeat comments. `id` is the numeric
`operational_events.id`; `eventId` is the UUID used for deduplication.

### Webhook signature

`X-Blackchin-Signature: t=<unixSeconds>,v1=<hexHmac>` where the HMAC-SHA256
input is `<timestamp>.<eventId>.<rawJsonBody>`. Consumers must verify the
signature, enforce a timestamp tolerance and deduplicate by event ID.
