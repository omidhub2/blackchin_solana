# Solana HD Wallet Architecture — Tenant API

This document describes the current tenant-scoped Solana wallet implementation. Customer wallet operations are exposed only under `/api/v1/tenant`; the retired global wallet, HD-wallet and transfer route modules are not mounted.

## Wallet model

| Resource | Purpose | On-chain address |
|---|---|---|
| HD wallet | Tenant-owned derivation and custody root | None; it is a logical parent |
| HD child account | Derived Solana address under an HD wallet | Yes; receive, balance and withdrawal source |
| Hot-wallet designation | Marks an eligible tenant HD child for treasury controls | Uses the child address; does not create a second key |

A company creates an HD wallet, provisions it, and allocates one or more child accounts. Deposits go to a child address. Withdrawals originate from an active child address. Sending to the company’s HD “root” is not possible because it has no on-chain address; use another child or any allowed Solana address.

## Tenant authorization

Every customer API call uses `X-API-Key`. Tenant identity is derived from the authenticated credential and signed database context; callers cannot choose a tenant ID in request bodies or access another tenant’s wallet records.

Supported customer scopes correspond to implemented routes:
- `wallets:read`, `wallets:write`, `addresses:write`
- `hot-wallets:manage`
- `deposits:read`, `transactions:read`
- `withdrawals:read`, `withdrawals:estimate`, `withdrawals:submit`, `withdrawals:approve`
- `webhooks:read`, `webhooks:write`

There are no customer SPL-token or other asset routes in this API version. Unsupported asset scopes are not issued. `deposits:write` is not a customer capability: deposits are detected from the chain and recorded by the scanner.

## HD lifecycle and routes

1. Create the tenant-owned HD root: `POST /api/v1/tenant/hd-wallets` (`wallets:write`).
2. Provision its remote custody material: `POST /api/v1/tenant/hd-wallets/:id/provision` (`wallets:write`).
3. Allocate child addresses: `POST /api/v1/tenant/hd-wallets/:id/accounts` (`addresses:write`).
4. Read wallet and child information using the corresponding HD-wallet/account GET routes (`wallets:read`).
5. Read balances from `GET /api/v1/tenant/wallets/:publicKey/balance` or `GET /api/v1/tenant/hd-wallets/:id/balance`.
6. Optionally register an eligible child as a hot wallet using `POST /api/v1/tenant/hot-wallets` (`hot-wallets:manage`).

Recovery-phrase consumption is a separate one-time endpoint, requires explicit confirmation, and returns sensitive output without caching. Do not log or persist that response in client logs.

## Custody and signing

In remote-signing mode, the API coordinates authenticated tenant operations, but signing is delegated to the isolated signer and independently authorized by the authority service. Envelope encryption keys are managed by Vault Transit. The signer verifies the wallet identity and operation intent before signing; API credentials alone do not expose the private key or mnemonic.

A child private key is derived only within the signer’s protected operation flow and is not returned by the API. Remote custody depends on the signer, authority, Vault Agent, their Unix sockets and tokens being active and correctly permissioned. The health readiness response should report signer and authority checks as healthy before creating or withdrawing from remote-custody wallets.

## Deposits and transactions

The scanner watches registered tenant child addresses, verifies confirmed/finalized native SOL transfers and records deposits idempotently. Partners can read:
- `GET /api/v1/tenant/deposits`
- `GET /api/v1/tenant/deposits/:signature`
- `GET /api/v1/tenant/monitoring/deposits`
- `GET /api/v1/tenant/transactions`

Deposit discovery is asynchronous and depends on the scanner being enabled, healthy RPC access, and the address being registered before scanning. A successful balance query alone does not create a ledger deposit record.

## Withdrawal safety and serialization

Withdrawals are available only from an active HD child owned by the authenticated tenant. The flow is:
1. Estimate fee and available balance with `POST /api/v1/tenant/withdrawals/estimate`. This is read-only.
2. Ensure the destination is activated in the operator-managed tenant allowlist and withdrawal policy is enabled.
3. Obtain a one-time approval bound to the tenant credential, child, destination, network and exact amount. Partner-issued approvals require both `withdrawals:approve` and `withdrawals:submit`.
4. Submit `POST /api/v1/tenant/withdrawals` with `Idempotency-Key` and the approval reference.

The service serializes wallet operations, reserves the tenant idempotency key before signing, persists the signed transaction identity before broadcast, and commits the ledger row with the completed idempotency state. Reusing the same key and exact intent replays the stored outcome; using it for a different intent is rejected. If broadcast or database completion is ambiguous after signing, the reservation remains locked for reconciliation; do not retry using a new key.

Only one in-flight withdrawal is allowed for a source wallet, and withdrawals cannot overlap an active sweep. Keep withdrawal reconciliation enabled in a remote-custody deployment. Never test this flow with a funded mainnet wallet until policy, allowlist, monitoring and recovery procedures have been reviewed.

## Webhooks

Tenant endpoints are managed under `/api/v1/tenant/webhooks`. Secret material is returned once on create/rotate, stored encrypted, and delivery is performed by the webhook worker with signed payloads and retry handling. Configure only HTTPS endpoints in production.

## Retired API paths

The previous global routes such as `/api/v1/wallets`, `/api/v1/hd-wallets`, and `/api/v1/transfers` are retired and return 404. Use the tenant-scoped routes documented in `API_REFERENCE.md`. Operator dashboard APIs remain under `/api/v1/dashboard` and use operator session/CSRF authentication, not partner API keys.

## Current chain scope

This API version handles native SOL on Solana. SPL tokens and EVM/TRON assets are not implemented by these routes.
