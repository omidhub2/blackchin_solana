# Walwel Mainnet workspace

Walwel supports Solana, BNB Smart Chain, Ethereum, TRON and Polygon. Network,
wallet/Child and asset selections are separate. Token visibility is saved per
customer/network. The catalog comes from verified, enabled core assets; customers
cannot change shared token contracts or financial policies. Each sending Child
pays its own network fee in SOL, BNB, ETH, TRX or POL.

The original Solana custody and account recovery paths are retained. The account
recovery words restore the Walwel account; they are not an exported HD seed.
Keys and signing remain in the existing private custody services.

## Customer transfer authorization

New-network transfers consume the customer's fresh Authenticator code against a
saved, expiring review. The Walwel service issues a short-lived, domain-separated
HMAC proof using its existing dedicated key. The proof binds tenant, user, action,
network/chain, root, account/index, source, destination, asset, exact atomic amount,
idempotency key and reviewed fee ceiling. Amounts never use floating point.

Only the private Authority receives the verification key. It checks the proof,
the exact persisted withdrawal and current tenant credential before auditing
`walwel_user_mfa` and issuing the existing signed signer capability. The context
is retained for safe continuation after the short proof expires. A pending,
unapproved proof cannot be reused after expiry. Fee increases require a new review.

Corporate requests retain independent administrator approval and approved
destinations. Walwel's customer authorization does not unfreeze policies, enable
disabled execution or increase limits. A customer recipient does not need a
separate corporate destination approval. Invalid Walwel proofs cannot fall back
to a human-approved capability. Signed bytes, receipts, reconciliation and
webhooks use the existing core workflow.

## Upgrade

Build a committed Linux source snapshot with `scripts/build-walwel-web-release.sh`.
Run `scripts/update-walwel-multichain.py ARTIFACT COMMIT SHA256 --activate` as root.
The installer verifies the artifact, unchanged identity/dependency files, dedicated
tenant and Mainnet health. It backs up the Walwel database and protected settings,
applies only the additive Walwel schema v2, and installs guarded source adapters
against `infra/walwel/multichain-host-baseline.json`.

Running service directories are inspected individually. In particular, the older
BSC engine is patched in place in a cloned release without replacing its policy
implementation. The other existing scanner/custody modules are retained. Root-only
registry backups are saved in `/var/backups/walwel`. Service overrides select the
prepared runtimes, with authenticated private health probes before Walwel starts.
Failure restores the previous runtime/configuration; additive schema and audit
evidence remain. No wallet, address or payment is created during deployment.

## Validation

Tests cover actual PostgreSQL-compatible schemas, user/network ownership, MFA,
exact atomic amounts, uncertain setup, idempotency, private authorization on all
four additional networks, corporate review preservation, fee ceilings and an
automatic BSC sign/broadcast/receipt cycle. Browser fixtures cover the five network
scopes, token preferences, Child selection, receive QR, transfer review, dark/light
themes and mobile layout. Browser fixtures never access real credentials or funds.
