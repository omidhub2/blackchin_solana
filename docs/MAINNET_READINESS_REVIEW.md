# Mainnet readiness review

The source now supports an explicitly activated Rust/Vault Mainnet profile.
Deployment remains conditional: see [the rollout and recovery runbook](MAINNET_VAULT_ROLLOUT.md).
The default is Devnet. Existing Devnet wallets are never relabelled as Mainnet.

Changes from baseline ebdc845: durable fenced webhook leases, atomic withdrawal
and reconciliation outbox events, pinned HTTPS webhook transport, mandatory
operator MFA for Mainnet, independent network checks in API/Authority/Signer,
bounded concurrent signer workers, durable lifecycle and account-batch work,
and conservative recovery of ambiguous remote signing intents.

Evidence must distinguish local Node/Rust/database tests, disposable CI
Unix-socket/Vault integration, actual deployed Devnet execution, coordinated
restore rehearsals and a controlled Mainnet transfer. The latter require the
operator's VPS and approved funding. This repository does not assert that they
have been completed on a target deployment.
