# TON Mainnet runtime — implementation checkpoint

**Not deployed and not ready for customer deposits or withdrawals.** This package
is separate from every running network. No production service or financial policy
has been changed. A catalog entry does not indicate an active runtime.

## Implemented and tested locally

- Mainnet address checksum/normalization and exact integer amounts (9 decimals).
- Wallet V5R1 with explicit Mainnet wallet ID. Deterministic hardened accounts at
  `m/44'/607'/0'/0'/index'`; encrypted server custody, not a browser wallet seed.
- Private capability-bound create/derive/sign operations, transactional replay,
  durable signed results, and atomic cancellation of expired unsigned intents.
- Native and Jetton message construction; Jetton wallet owner/master checks.
- Raw and TEP-467 normalized external-message hashes.
- Separate business, signer and Authority schemas, API transport and core routes.
- Per-tenant wallet ownership, zero-based HD children and single-account hot roots.
- One USD policy across enabled assets, UTC daily quota reservations and mandatory
  fresh, asset-bound price quotes. Policies start frozen/disabled.
- Corporate approval and dedicated Walwel user-MFA proof authorization. Issuing a
  signing capability requires a private live-credential check and TON preflight.
- Automatic withdrawal continuation. Signed data commits before a single broadcast
  attempt; uncertain delivery reconciles without creating another payment.
- Transactional event outbox and webhook endpoint/delivery schema.

Run `npm ci --ignore-scripts` and `npm test` here. PostgreSQL integration tests use
PGlite; RPC and broadcast tests use explicit fixtures. They do **not** establish
live provider behavior or end-to-end production readiness.

## Remaining activation gates

1. Verify the protected TON Center Mainnet credential and pin the official
   zerostate. `scripts/store-toncenter-credentials.py` performs only this step.
2. Finish/test the real fee/emulation adapter, bounded native/Jetton deposit
   scanner, masterchain-finality/trace reconciliation and token import/catalog.
   Transaction seqno or broadcast acceptance must never imply payment success.
3. Finish the HTTP webhook delivery worker using the existing SSRF-safe outbound
   request rules, encrypted endpoint secrets, signatures and bounded retry leases.
4. Provision isolated PostgreSQL roles/grants, a dedicated Vault Transit key and
   Agent, protected service configurations and authenticated process launchers.
5. Connect TON private review to existing dashboard identities/MFA. Wire the
   shared dashboard and Walwel UI, including Jetton balances, receive addresses,
   network fees, finality and transaction links. No active TON picker has shipped.
6. Pass real read-only provider probes, process recovery and HTTPS readiness
   checks before publishing a receiving address or enabling a withdrawal policy.

`createTonEngine` rejects withdrawal execution without injected fee and USD policy
adapters. `createTonAuthority` rejects signing without a private preflight. There
is deliberately no production installer or activation command in this checkpoint.
The provider key alone does not complete these gates.

## Security boundaries

Use distinct business, signer, review and core-authorization keys. Transport binds
audience, TON network ID, method, path, body hash, nonce and expiry. The API derives
the tenant from the authenticated actor and never accepts a body tenant override.
Signer/Authority databases must not be readable by the business API. Only the
private identity service may consume administrator/customer MFA proofs.

Never delete a pending signed withdrawal or free its account reservation merely
because a timeout elapsed. Recover private signer evidence first, then reconcile
the exact message against finalized, complete recipient execution. An unsigned
intent may expire only after the signer atomically records its cancellation.

## Protocol references

- [TON API overview](https://docs.ton.org/api/overview)
- [TON Center indexed API schema](https://toncenter.com/api/v3/doc.json)
- [Jetton standard](https://docs.ton.org/contracts/standard/tokens/jettons/overview)
- [External message tracking and normalization](https://github.com/ton-connect/sdk/blob/main/guidelines/transaction-by-external-message.md)

The network ID is `ton-mainnet`, chain global ID `-239`. The native symbol is
`GRAM` according to the current [official TON site](https://ton.org/); protocol
identifiers, derivation paths and existing chain history do not depend on branding.
