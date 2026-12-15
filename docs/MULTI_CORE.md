# Multi-core foundation

The original foundation adds network discovery, disabled-network UX, draft profiles,
integer amounts and an adapter/runtime contract. The optional Ethereum/BNB runtime
and global dashboard selector are documented in [EVM_RUNTIME.md](EVM_RUNTIME.md).
Bitcoin, Dogecoin and TRON remain planned. Solana retains its existing pipeline.

## Compatibility boundary

- Existing tenant URLs, Solana network names (`mainnet-beta`, `devnet`, `testnet`),
  lamport amounts, signing context, Authority approval, idempotency, ledger and workers
  keep their existing contracts. No automatic mapping rewrites persisted rows.
- Canonical catalog IDs are `solana-mainnet`, `solana-devnet`, `solana-testnet`,
  `bsc-mainnet`, `bsc-testnet`, `ethereum-mainnet`, `bitcoin-mainnet`,
  `dogecoin-mainnet`, `tron-mainnet`.
- Only the configured legacy Solana runtime is advertised as available. This means
  installed runtime, not RPC health, funded balance or permission to withdraw.
- Discovery never creates a key, installs an adapter, starts a worker or enables signing.
- Original API clients can omit network selection. Explicit unsupported `networkId`
  query/body selections or `X-Network-Id` headers on tenant routes fail closed.
  A matching body field is still subject to the original route's strict schema.
- Optional EVM business routes use `/networks/:id/...` with their own configured
  service, database and custody. They never dispatch through legacy Solana endpoints.

## Authenticated discovery

- Tenant: `GET /api/v1/tenant/networks`, `GET /api/v1/tenant/networks/:networkId`.
  Both require the existing tenant key and `wallets:read` scope.
- Dashboard: `GET /api/v1/dashboard/networks` and
  `GET /api/v1/dashboard/networks/:networkId/profile`, with existing operator sessions.
- Walwel: `GET /api/walwel/networks`, with an activated MFA-verified account session.
  Wallet mutation `networkId` selections are checked before reaching custody.
- Discovery works without migration 0030 or a feature flag. It never exposes RPC URLs,
  provider credentials, ciphertext, private keys or recovery words.

## Dashboard and Walwel

The dashboard Network page has a network selector, immutable identity metadata,
per-network draft settings and existing Solana live status only for its actual runtime.
Selecting an uninstalled network never shows Solana scanner status as that network's data.
The top-level selector now switches all financial menus to a separate EVM workspace.
The original profile-draft catalog remains descriptive; actual EVM readiness comes
from its dedicated service, not a draft activation flag.

Walwel offers a network selector. An unavailable selection hides Solana balances,
receive addresses, setup and transfer forms. Switching networks does not move funds
or submit a payment. Account security and MFA remain account-wide. The current chain's
wallets and child indices remain intact when switching back.

## Draft configuration, not runtime activation

Migration `0030_multi_core_profile_drafts.sql` creates only two new tables:
`network_profile_drafts` and append-only-for-runtime `network_profile_audit`.
It does not alter any applied Solana migration, business table, role membership,
encrypted root, Authority schema or funds. The existing Mainnet control role gets
draft read/write and audit append privileges; tenant/deposit roles receive no grants.
Other installations must explicitly grant these narrow privileges to their control role.

Draft writes are off by default. After a separately reviewed migration deployment,
an operator can set `MULTI_CORE_PROFILE_DRAFTS_ENABLED=true` on the core API.
The existing second administrator (session + CSRF) can then PATCH a draft with
`{ "expectedVersion": 0, "profile": { ... } }`. Stale edits return 409.
Profile changes and their audit entry commit together or both roll back.
The currently running Solana profile is protected from this editor.

Common draft fields: `rpcSecretRef`, `fallbackRpcSecretRef`,
`requiredConfirmations`, `startHeight`, `maxFeeAtomic`, `parameters`.
References look like `secret:bsc/mainnet/primary`; they are identifiers, not credentials
or URLs. This phase deliberately includes no secret resolver or RPC connection tester.
EVM drafts have `gasLimitCeiling`; Bitcoin/Dogecoin drafts have `feeRateCeiling`;
TRON drafts have `energyLimit` and `bandwidthLimit`. Adapter implementations must
define exact parameter units before using them. Unspecified fields remain null.

There is no draft `enabled` switch. Saving a profile never changes live services.
Do not use the frontend-only theme updater for this branch: it changes API code and
adds an optional migration, so it requires a separately reviewed full deployment.

## Implementing the next adapter

1. Implement and test address encoding, derivation, immutable key identity, native
   assets, fee model, chain identity verification and independently validated signing
   intent. A chain ID alone is not sufficient evidence for every supported family.
2. Provide every method in `ADAPTER_METHODS`, bound to an exact catalog network ID.
   An imported registry is empty and starts nothing. Registration requires independent,
   network-bound scanner/reconciler lifecycle objects and has no default adapter.
3. Use `networkOperationKey` for new network/tenant/operation queues and reservation
   namespaces. Never repurpose or migrate existing Solana keys silently.
4. Add new business storage with composite network+tenant identities. Address reuse
   across EVM networks must not collide. Track token identity by network and contract;
   native assets use `<networkId>:native`. Keep quantities as atomic integer strings
   and asset decimals as metadata; `parseAtomic`/`formatAtomic` avoid floating point.
5. Add family-specific durable state: EVM nonce/fee replacement, Bitcoin/Dogecoin UTXO
   reservation and change, TRON resource/expiry evidence. A generic timeout must not
   release uncertain signed reservations.
6. Bind the network and asset identity into policy, approvals, signer capabilities,
   idempotency, chain evidence and webhook events. Unknown outcomes stay tracked.
7. Test on a test network, validate failure/reorg/replay/isolation cases and require an
   explicit reviewed activation before advertising execution capability.

## Verification

`npm run test:multi-core` tests discovery auth/scopes, network fallback rejection,
exact atomic units, family-specific validation, disabled-by-default runtime registration,
profile version conflicts, PostgreSQL audit rollback and least-privilege grants.
The migration test verifies an existing Solana sentinel row is unchanged.
Run the existing Solana/tenant/custody/reconciliation regressions separately.
Both web apps require typecheck/build; Walwel `npm run verify:ui` uses isolated browser
fixtures to check unavailable-network selection and return to existing Solana balances.

## Deploying on the existing VPS

`scripts/build-multi-core-release.py` builds both Linux frontends sequentially, with
private temporary copies of the exactly matching installed dependencies. The artifact
contains source and compiled frontends, not another gigabyte of dependencies. It runs
isolated new-feature and Solana regressions and never changes production paths.

`scripts/deploy-multi-core.py ARTIFACT COMMIT SHA256` performs read-only artifact,
dependency, protected-source and original-migration checks. With `sudo` and `--activate`,
it stages separate releases using unchanged dependency hardlinks, applies only additive
migration 0030 through the existing root-only migrator.env, verifies Mainnet readiness,
and enables draft storage through a dedicated core API drop-in. It restarts only the
two APIs and two web services. Signer, Authority, Vault and private identity services
remain running. Existing keys, tenants, policies, passwords and MFA are preserved.

Activation failure restores both previous release pointers and the draft flag. The
additive migration is retained; no migration history or draft data is deleted. Run the
new release's read-only preflight when verifying a rollback with migration 0030 retained.
Root activation can be launched as a systemd transient unit to survive an SSH disconnect.
