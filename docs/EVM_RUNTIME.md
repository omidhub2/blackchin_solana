# Ethereum and BNB Smart Chain runtime

## Scope and activation

`services/evm` is an optional, independent runtime for Ethereum (mainnet/Sepolia)
and BNB Smart Chain (mainnet/testnet). It supports native ETH/BNB and registered,
standard ERC-20/BEP-20 exact-amount tokens. A token is identified by network and
contract address, never its display symbol. There are no default USDT contracts.

The operator dashboard has a global selector and separate EVM views for wallets,
HD/Child/hot accounts, receive addresses, balances, deposits, withdrawals,
transactions, audit, independent approval, policies, assets, worker health and
webhooks. Child indices start at zero. API credentials and user settings remain
platform-wide. EVM views do not mount Solana financial pages or reuse their cache.
An unconfigured EVM service displays an error, not a zero balance or a live badge.

This is implementation and local fixture validation, **not an activated Mainnet
deployment or an external security audit**. Live RPCs, separate databases,
service identities, Vault policies and testnet validation are still required.
`executionEnabled` defaults to false. Existing Solana database migrations, wallet
keys, Rust signer and transfer workers are not modified by EVM provisioning.
Walwel's existing Solana integration remains unchanged; its EVM user-to-wallet
binding and proof-based automation are not enabled by these corporate routes.

## Database layout

Each network has three NEW databases and distinct logins. They may share the
PostgreSQL cluster, but may not share data tables, keys or signer credentials.

| Network | Business DB | Private databases |
| --- | --- | --- |
| Ethereum | `blackchin_evm_ethereum_mainnet` | suffix `_signer`, `_authority` |
| BNB Smart Chain | `blackchin_evm_bsc_mainnet` | suffix `_signer`, `_authority` |
| Sepolia | `blackchin_evm_ethereum_sepolia` | suffix `_signer`, `_authority` |
| BSC testnet | `blackchin_evm_bsc_testnet` | suffix `_signer`, `_authority` |

The existing `blackchin_mainnet_v2` Solana DB stays in place. EVM provisioning
refuses any existing public tables, incorrect database name or migrator identity.
It validates all three targets before installing schemas, and commits each DB
separately. A failure may leave earlier NEW databases initialized; inspect the
result instead of rerunning blindly. It never resets migration checksums or drops
databases. Its schema history is independent of Solana migrations 0001–0030.

Business DB contains roots/accounts, assets, policies, approved destinations,
withdrawals, reserved nonces, immutable receipts/history/chain events, scanner
cursor, audit and webhook outbox. Amounts are decimal integer strings stored in
`numeric(78,0)`, not floating-point or JavaScript numbers. Native assets use 18
decimals; registered tokens use their verified on-chain decimals.

API role can reserve requests but cannot update signed transaction bytes,
assets, policy limits or approvals. Worker role updates execution state and
appends evidence. Reviewer role configures assets/policies/destinations. Signer
and Authority logins have no access to the other private database. Credentials
and tenant state remain in the existing control plane and are rechecked through
a separate HMAC-authenticated, read-only bridge immediately before signing.

## Custody and independent review

The EVM signer is a separate Node/ethers service and OS user; it does not replace
or extend the Solana Rust binary. Mnemonics stay in the private signer DB as
AES-GCM envelopes with fresh DEKs wrapped by a per-network Vault Transit key.
The only allowed key name is `blackchin-evm-<network-id>`. Give its own Vault Agent
identity encrypt/decrypt access to that key only. The API has neither that token
nor the Authority private key. Buffers are wiped best effort; JavaScript strings
and ethers objects cannot provide guaranteed memory zeroization. Disable core
dumps, restrict service users, and protect both encrypted backups and Vault keys.

New EVM roots use fresh 24-word entropy internally and the BIP-44 path
`m/44'/60'/0'/0/{index}`. No plaintext key or mnemonic export route is provided.
Root creation, Child derivation and transfers enter the private Authority queue.
The existing second dashboard administrator uses their existing session,
CSRF token and a fresh MFA code. No independent new administrator account is
created. Changing policy limits freezes that policy; a later versioned save
explicitly unfreezes it. Destination registration requires another administrator
to approve it; revoked destinations can explicitly return to pending.

Capabilities are Ed25519 signatures bound to network/chain, tenant, request,
root/Child, exact source/destination, asset/amount, unsigned transaction hash,
fee ceiling and deadline. Signing only permits native transfers or ERC-20
`transfer(address,uint256)`. Arbitrary calls, approvals, deployments, blob and
authorization transactions are rejected. The signer commits idempotent results
before returning. Worker/client retries recover the same result.

## Execution and deposits

ETH uses EIP-1559 and BSC uses legacy gas pricing. RPC chain ID and a pinned
genesis hash must both match. Tokens require deployed code, matching decimals
and a stored code hash, rechecked before estimating/signing. Proxy implementation
upgrades can leave proxy bytecode unchanged; operators must vet token upgrade
administration. Fee-on-transfer/rebasing/blacklist behavior is outside guaranteed
exact-amount support; missing exact transfer evidence stays under review.

Only one live withdrawal may reserve a source account. Nonce and intent are
saved before signing; signed bytes and local hash are saved before broadcasting.
After independent approval, workers continue without a client retry. Unknown
broadcast outcomes retain the nonce/source lock and rebroadcast **the same bytes**.
Successful or reverted canonical receipts release the lock after finality, and
persist fee, receipt and history. Reverted EVM transactions still consume gas.

EVM signed transactions do not expire like Solana blockhash transactions. Time
alone, an RPC timeout or a missing receipt must never unlock a signed intent.
Unsigned expiry can unlock only after the signer serializes a durable cancellation
tombstone after the intent deadline plus a 120-second capability grace period.
An ambiguous signed operation needs canonical receipt/nonce reconciliation; there
is no automatic fee replacement/cancellation or unsafe manual unlock endpoint.
The runtime does not promise a final network result in 30 seconds.

Deposits use persistent block/hash cursors and receipt-verified native transfers
and ERC-20 logs. `nativeTraceMode=parity` requires `trace_block` support for internal
value transfers; a provider failure is not silently downgraded. `direct-only` is
an explicitly limited mode and misses internal contract transfers. Ethereum also
requires the finalized block tag; BSC uses the configured confirmation depth.
A finalized parent/hash mismatch quarantines scanning and new submissions.
Choose the start height before enabling accounts and fund only after scanning
is healthy. This version does not automatically backfill newly registered tokens
or accounts into historical blocks, or auto-resolve a finalized reorganization.

Webhooks have independent encrypted secrets, HMAC signatures, HTTPS/DNS pinning
and a durable outbox. Receivers must verify signatures and deduplicate event IDs.
Delivery is at least once; one endpoint failure may redeliver to other endpoints.
The status API remains available independently of webhook delivery.

## Tenant REST routes

Use the existing tenant `X-API-Key`, explicit network path and existing scopes:

```
GET  /api/v1/tenant/networks/bsc-testnet/assets
GET  /api/v1/tenant/networks/bsc-testnet/hd-wallets
POST /api/v1/tenant/networks/bsc-testnet/hd-wallets
POST /api/v1/tenant/networks/bsc-testnet/hd-wallets/{rootId}/accounts
GET  /api/v1/tenant/networks/bsc-testnet/accounts
GET  /api/v1/tenant/networks/bsc-testnet/accounts/{id}/balance?assetId=...
POST /api/v1/tenant/networks/bsc-testnet/withdrawals/estimate
POST /api/v1/tenant/networks/bsc-testnet/withdrawals
GET  /api/v1/tenant/networks/bsc-testnet/withdrawals/{idempotencyKey}
GET  /api/v1/tenant/networks/bsc-testnet/deposits
GET  /api/v1/tenant/networks/bsc-testnet/transactions
GET  /api/v1/tenant/networks/bsc-testnet/operations
GET  /api/v1/tenant/networks/bsc-testnet/webhooks
POST /api/v1/tenant/networks/bsc-testnet/webhooks
```

Create body: `{"label":"Treasury","kind":"hd"}`. Derive body: `{"count":3}`.
Estimate/withdrawal body:
`{"accountId":"UUID","assetId":"bsc-testnet:native","to":"0x...","amount":"0.001"}`.
For submit, add `Idempotency-Key` and preserve it with the exact request. Never
generate a new key just because an HTTP response was lost. Tenant identity is
taken from the authenticated credential; a supplied `tenantId` is ignored.
Scopes are `wallets:read/write`, `withdrawals:estimate/submit/read`,
`deposits:read`, `transactions:read`, `webhooks:read/write`.

## Deployment preparation

The EVM package pins Fastify 5.12.9 and overrides the ethers transitive `ws`
dependency to 8.23.2. These resolve the reviewed
[Fastify malformed-URL advisory](https://github.com/advisories/GHSA-p68q-wchp-6fh7)
and [ws memory-exhaustion advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)
without downgrading ethers. Its dependency audit is scoped to this package;
existing core and Walwel dependency locks are preserved and need their own
security maintenance and regression-tested upgrades.

1. Build on a non-production Linux machine using `scripts/build-evm-release.sh`.
   This installs only the pinned isolated EVM package, tests it and prunes dev
   dependencies. Build/update the core API and dashboard separately with these
   source changes. `build-production-release.sh` includes the isolated package
   for optional private-review imports. The old foundation-only deploy helper
   is not an EVM deployer.
2. Use `node services/evm/provision.mjs --plan bsc-testnet` to REVIEW role/database
   SQL, then create the explicit new OS identities, PostgreSQL roles and DBs.
   Plan roles have no passwords: use correctly scoped local peer mappings.
3. Configure the root-only `migrator.json` template. Run `--install PATH` under
   its mapped migrator OS identity. No credentials enter an API environment.
4. Generate independent bridge, signer transport, Authority transport,
   authorization and webhook keys plus an Ed25519 Authority pair. Never reuse
   Solana transport credentials or Vault transit keys. Distribute copies only
   to the two identities that need each shared key. No API identity receives a
   signer transport key or private Authority key.
5. Fill the examples in `infra/evm`. Map separate ports per network (e.g.
   BSC testnet 3200/3202/3203, Sepolia 3210/3212/3213; avoid existing services).
   Templates use underscore systemd instance names: `bsc_testnet`, and canonical
   hyphenated network IDs inside JSON. Protected configs and secret files must
   have no access for others (typically root:service-group 0640, dirs 0750).
6. API and worker run as their own local peer users. The existing private review
   process additionally needs ONLY explicit peer mappings to EVM reviewer and
   Authority roles. Never map its OS identity to signer or migrator roles.
7. Set core `EVM_BRIDGE_CONFIG_FILE` to the protected bridge JSON. Set private
   review `EVM_REVIEW_CONFIG_FILE` to the protected review JSON; its EVM imports
   are lazy and fail independently of existing Solana review. Add the provided
   nginx review/internal-location snippet and test `nginx -t` before reload.
8. Install the systemd templates after reviewing their exact paths/users. Enable
   only testnet instances first, keep execution disabled, verify DB/RPC identity,
   worker health, restrictive grants, Vault backup/restore and service restarts.
9. Enable execution explicitly, provision an empty root/Child through independent
   review, register a test token and destination, configure/unfreeze bounded
   policy, and test small testnet native/token sends and deposits, retries,
   revocation and receipts/webhooks. Mainnet activation is a separate step.

No step above requires changing the Solana DB URL or migrating its keys. Current
VPS capacity must be checked before adding services; do not build large dependency
trees on a nearly full production root disk.

Receive-only Mainnet staging:
- Set `withdrawalsEnabled: false` in BOTH API and worker JSON configuration.
- The API rejects submission with `WITHDRAWALS_DISABLED` before database/RPC access.
- The worker skips withdrawal processing; custody setup and deposit scanning remain available.
- Health exposes the flag and requires custody/scanner health for receive readiness.
- The dashboard disables withdrawal creation when health reports receive-only mode.
- This switch must not be used to abandon previously signed/pending withdrawals. Stage it only on a fresh instance with no withdrawal history.
- `scripts/prepare-bsc-mainnet-databases.py --prepare` provisions only fresh isolated BSC Mainnet databases using the installed schema. It does not activate runtime services or create receiving addresses.
- The initial native-BNB test uses direct transfers. A direct-only scanner does not account for contract-internal transfers; do not use exchange batches, bridges or contracts for that test.

Tenant API wallet setup:
- With `autoTenantSetup: true`, new Tenant API create/derive operations use an independent API-to-Authority setup proof bound to the exact context. Configure `setupProofKeyFile` on API and private review only; workers must not read this key.
- Authority verifies that proof, the persisted business operation, and live tenant/credential `wallets:write` authorization before recording `automatic_wallet_setup` audit evidence and issuing a short-lived signer capability.
- Transfers (`sign`) and dashboard-created roots/accounts retain independent human approval. A revoked or expired credential cannot authorize pending setup.
- Old operation contexts without the setup proof preserve their original approval behavior; do not rewrite their contexts or audit history.
- `apply-auto-tenant-setup.py` enables this policy only for BSC Mainnet, preserves the receive-only withdrawal guard, and restarts only its API and the private dashboard review service. Existing signer roots, keys and migrations remain intact.
