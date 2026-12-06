# Independent approval authority

Run `node scripts/authority-server.mjs` under an OS identity separate from the API and Rust signer. This process alone receives the approval signing key. The signer receives the corresponding public key. The API receives two separate transport tokens for the authority and signer sockets.

## Database roles

Apply `authority-schema.sql` to a dedicated database using its owner identity. Give a separate approval administrator INSERT and the ability to revoke approvals. Give the authority runtime only SELECT and UPDATE(request_hash,capability) on `signer_authority_approvals`. The API and signer identities must have no access. Keep database credentials and the private key outside the repository in mode-0600 files.

Each approval contains a unique reference, an exact public operation context, a maximum fee in lamports and an expiry. The authority compares the request with that stored context. For signing, it independently checks the configured network's canonical genesis hash, blockhash validity and current fee before producing an Ed25519 capability. It commits the issued capability before returning it. Retrying the same approval with the same message returns the same capability while valid. Changing its message fails. Expired signing or creation capabilities require reconciliation and explicit operator action. Derivation capabilities may be renewed under the same unexpired approval because they return public data.

The approval administrator must establish tenant ownership and approve the business action independently. Do not give the API credentials to insert or alter approvals. The existing application withdrawal approval alone does not create an independent authority approval.

| Environment setting | Meaning |
| --- | --- |
| `AUTHORITY_SOCKET_PATH` | Absolute Unix socket path in a directory protected from API writes |
| `AUTHORITY_TOKEN_FILE` | Authority transport token, at least 32 characters |
| `AUTHORITY_PRIVATE_KEY_FILE` | Ed25519 private key in PEM format |
| `AUTHORITY_DATABASE_CONFIG_FILE` | JSON PostgreSQL configuration using an absolute local socket `host` |
| `AUTHORITY_SOLANA_RPC_URL` | Independently configured HTTPS RPC endpoint for the selected network |
| `AUTHORITY_SOLANA_NETWORK` | `devnet` by default; explicitly `mainnet-beta` for an isolated Mainnet deployment |
| `MAINNET_CUSTODY_ENABLED` | Must be `true` for the Mainnet Authority profile |

The Node API uses `WALLET_SIGNING_MODE=remote`, `SIGNER_SOCKET_PATH`, `SIGNER_TRANSPORT_TOKEN`, `AUTHORITY_SOCKET_PATH` and `AUTHORITY_TRANSPORT_TOKEN`. Missing remote settings fail configuration. Local private-key creation, loading and signing are disabled in this mode. Legacy mode remains available for existing installations and must be selected deliberately when deploying an existing legacy system.

## Public context

All contexts have `operation`, positive string `tenantId` and `hdWalletId`, `network` equal to the selected `devnet` or `mainnet-beta` profile, and hardened `accountIndex` from zero through 2147483647. Mainnet requires a fresh independent environment; use [the rollout procedure](../../docs/MAINNET_PRODUCTION_DEPLOYMENT.md).

Signing adds `publicKey`, `toPublicKey`, integer `lamports` and a stable `intentId`. The exact serialized `message` is bound when the authority consumes the approval. Only canonical native SOL transfers with the sender as fee payer are accepted. A separate approval for the same tenant business intent is blocked by the database unique index.

Lifecycle operations are `set-root-status` and `set-child-status`, with boolean `active`. Root status uses account index zero. Each transition needs a fresh approval reference. Revoking a wallet cannot revoke signatures already issued, so pending transactions need reconciliation.

## Root provisioning and child derivation

With remote mode enabled, `POST /api/v1/tenant/hd-wallets` reserves metadata with status `provisioning` and returns its independent approval context. All mnemonic fields in the API database are NULL.

After the approval administrator authorizes that context, `POST /api/v1/tenant/hd-wallets/{id}/provision` creates the root inside Rust and activates its public metadata. The default approval reference is `hd-wallet-create:{tenantId}:{id}`. The API returns no recovery phrase or phrase token.

If Rust committed creation but application activation failed, reconcile the existing root and authorize a `derive` operation at index zero under `hd-wallet-recover:{tenantId}:{id}`. Then call the provisioning endpoint with `recoverExisting=true`. This recovers the public identity without creating another root.

Creating child accounts uses independent derivation references `hd-wallet-derive:{tenantId}:{id}:{accountIndex}`. Existing allocation locking and uniqueness constraints remain in use. A failed application transaction may leave a registered public child inside the signer. Retrying the same index derives the same public key.

Root status changes use the existing tenant root PATCH endpoint with `status` and `approvalReference`. Child status changes use `PATCH /api/v1/tenant/accounts/{publicKey}/status` with the same fields. Disabling updates the signer before application metadata. Enabling first permits the application metadata, while Rust continues to deny signing until the independent enable operation succeeds. Partial failures need reconciliation and retry with the original approval. The two databases do not provide a distributed transaction.

The sweeper service has remote signing hooks, but its scheduled worker does not yet supply the independent remote signer and approval context. Automated sweeping is not qualified for Mainnet and Mainnet startup rejects enabled sweeper switches. Do not treat the presence of the hook as an implemented production execution path.

## Verification boundaries

The disposable integration test runs the authority service over a real Unix socket with a separate database and restricted runtime role. The default mode injects RPC test responses. The optional live mode has also passed with verified Devnet RPC checks and finalized transfers funded by an operator-authorized wallet. The Rust signer runs in a separate process with real Vault Transit. OS identity isolation, persistent Vault configuration, target-host Devnet verification, offline migration and restore drills need separate verification before deployment readiness can be claimed.

## Recovering a committed signing result

Authorize `lookup-intent` with the original tenant, root, index, sender, destination, amount and intent identity. Supply the original serialized message from the consumed signing capability. A fresh lookup approval returns the stored signature only when the exact message hash and registered wallet identity match. This operation performs no new signing and does not require Vault to be available. The integration test retrieves an existing signature after the original signing grant expires and after Vault is stopped.

On coordinated authority-key rotation, stored capabilities are checked against the currently configured authority key before replay. Stale financial capabilities are rejected without issuing replacement signing authority. Only read-only derive grants can be reissued for the same approved identity and request hash. Reconcile consumed pending signing approvals, and use a fresh independently approved lookup-intent request to recover any already committed wallet signature. The signer validates the current authority signature before replaying its durable response, so an old authority grant is not a recovery credential after rotation.
