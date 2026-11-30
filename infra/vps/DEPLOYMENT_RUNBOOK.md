# VPS custody bootstrap runbook

This runbook records the host provisioning sequence for the independent Rust signer, Vault Transit and approval authority. It is not a database migration and does not claim that a target host is production-ready. Run the steps against a reviewed commit and keep secrets out of the repository.

## Deployment boundaries

- The application database may remain on Neon. **blackchin_multi** remains the application database.
- The Rust signer and approval authority require separate PostgreSQL databases on the VPS. The current Rust clients use a local PostgreSQL Unix socket; Neon is not a substitute for these two databases.
- Vault storage, signer roots, signer intent history and authority approvals are security-critical state. Back them up together and test restoration.
- **WALLET_SIGNING_MODE=remote** disables local private-key signing globally. Existing standalone wallets cannot be converted to HD roots without changing their on-chain addresses. Keep the API in legacy mode until the effect on existing standalone operations has been explicitly handled.
- These service templates require path adjustments when the checkout is not under **/opt/blackchin**. Do not copy a unit file into systemd without reviewing every path and identity.

## Host prerequisites

The templates are sized initially for a 2-vCPU / 4-GB Linux host. Confirm available disk, RAM, systemd, PostgreSQL, Rust/Cargo, Node and Docker before installation. Pin the OS, package and application versions used by the deployment.

For Ubuntu 24.04, install the PostgreSQL 16 server package (the postgresql-client package alone only provides psql). Start the cluster and confirm:

    sudo pg_lsclusters
    sudo -u postgres psql -Atc "SHOW fsync; SHOW full_page_writes;"

Require the intended cluster to be online and both durability settings to be on.

## OS identities and socket groups

Use separate non-login users for signer and authority, plus separate socket groups. The API's service user receives membership in those groups so it can connect only to the two mode-0660 Unix sockets; it does not receive access to either security service's secret files or databases. If the API runs as an interactive user, restart its process after changing group membership so the new supplementary groups take effect.

Before creating an identity on an existing host, check whether it already exists. Do not blindly rerun useradd or groupadd. Keep Authority private-key files, signer transport-token files and database configuration files outside the checkout with owner-only access.

## Dedicated local PostgreSQL databases

Never apply either security-service schema to Neon, the application database, or the other security-service database.

From the reviewed repository checkout, run:

    sudo bash infra/vps/bootstrap-local-databases.sh

The script checks local PostgreSQL durability settings and required OS identities, creates only missing database roles/databases, keeps the two owners separate from runtime logins, applies the initial schemas transactionally, grants the documented minimum table privileges, verifies peer authentication and confirms the API OS identity cannot connect to either security database. It does not read or modify Neon or the application database. It assumes the API OS account is named blackchin; for a different account, set BLACKCHIN_API_USER before invoking the script.

The bootstrap is safe to rerun after a successful initial setup: it recognizes the complete initial table sets and reapplies grants. It stops without applying a schema if it finds a partial table set or an unexpected database owner. Review that state manually; never drop a security database just to make the script pass. This script provisions only the initial schema baseline. Future schema changes must be delivered as explicit, versioned migrations rather than appended to the initial schema.

## Persistent Vault

The package-generated Vault configuration may bind to 0.0.0.0. Review it before starting the service. A single-host deployment must bind the API listener to loopback only. The signer implementation permits plain HTTP only for a loopback Vault address; any non-loopback Vault endpoint must use HTTPS with a certificate the signer trusts.

The current single-host profile uses persistent file storage at /opt/vault/data and a loopback listener at 127.0.0.1:8200. Restrict the data directory to the Vault service identity (normally mode 0700), enable the file audit device, and confirm with ss that port 8200 is not exposed on a public interface. File storage is durable for a single host but has no Vault HA; loss of both the host and its protected backups can make signer roots unrecoverable.

Initialize Vault once only. With Shamir sealing, the default operational plan is five key shares with a threshold of three. Store the shares separately and offline; do not paste them, the initial root token, or the Agent SecretID into logs, chat, Git, or shell command arguments. After host reboot, enter three distinct shares interactively to unseal. Keep the root token only for bootstrap administration; create least-privilege policies and AppRole credentials, then revoke the root token used for setup.

Enable the Transit secrets engine and create blackchin-envelope as aes256-gcm96 with exportable=false and allow_plaintext_backup=false. Verify the resulting key metadata, including that deletion is disabled. Give only the signer policy access to encrypt/decrypt that named key. The signer must receive its Vault token from the Vault Agent sink, never from the API environment.

The signer policy also needs explicit self-token lookup (read on auth/token/lookup-self) and renewal (update on auth/token/renew-self) for Agent token lifecycle. Do not grant the signer policy mount, key-management, policy-management, or token-creation capabilities.

After Transit and the OS identities are ready, bootstrap the signer AppRole and Vault Agent from the repository:

    sudo bash infra/vps/bootstrap-vault-agent.sh

The script prompts for the Vault bootstrap token without echoing it, verifies the existing Transit key settings, installs the signer policy and AppRole, and stores AppRole credentials with restricted permissions outside the checkout. It then enables the Vault Agent service and verifies its token sink. The script does not print credentials; do not copy secret values into chat or terminal logs. Keep the administrative token secured until all Vault-side service setup is complete, then revoke it as a separate final hardening step. It preserves existing AppRole credential files on reruns and fails if only one credential file exists. The AppRole SecretID expires after 30 days and must be rotated deliberately before expiry.

## Service installation and staged activation

1. Build and test blackchin-signer-server from the reviewed commit with Cargo's lockfile:
   
       cargo test --locked --manifest-path nitro/signer-server/Cargo.toml
       cargo build --release --locked --manifest-path nitro/signer-server/Cargo.toml

2. From the repository checkout, run `sudo bash infra/vps/install-security-services.sh`. This installs the built binary and the minimal Node authority runtime into a root-owned `/opt/blackchin` tree, installs the signer and authority unit files, and reloads systemd. It refuses to overwrite an existing `/opt/blackchin` and does not create secrets, enable either service, or start them. The installer targets Ubuntu's `/usr/bin/node` and the provided unit paths; review those if the host differs.

3. From the repository checkout, run `sudo bash infra/vps/bootstrap-security-identities.sh`. It verifies the local peer database connections and Agent sink, creates a new Ed25519 Authority key and unique signer/authority transport tokens, and writes service-specific mode-0600 files under `/etc/blackchin-signer` and `/etc/blackchin-authority`. It writes API transport settings to `/etc/blackchin/api-remote.env` for the API identity to read later. The script prints no private key or tokens, starts no service and does not change the API signing mode. It refuses to overwrite any existing generated configuration. Back up the Authority private key securely; losing it invalidates the signer trust relationship and existing approvals.
4. Before starting services, inspect only the ownership and mode of generated files with `sudo find /etc/blackchin /etc/blackchin-signer /etc/blackchin-authority -maxdepth 2 -type f -exec stat -c '%U:%G %a %n' {} \\\;`. Do not use `cat` on secret files or paste their contents into logs/chat.
5. Start Vault Agent, then signer, then authority; verify each with systemctl, Unix socket permissions, journal logs and the authenticated health probes. Vault must be unsealed before the Agent and signer can become ready.
6. Keep the API in legacy mode while infrastructure is prepared. Remote API mode requires both working sockets and transport tokens and changes signing behavior for existing standalone wallets. Do not switch the production API merely to test service startup.
7. Only after service isolation, database grants, Transit wrap/unwrap, Agent renewal, independent approvals, backups and a no-broadcast Devnet integration have been verified should the remote API mode be considered.

## Rerun and recovery rules

| Operation | Rerun rule |
| --- | --- |
| OS user/group creation | Check first; create only missing identities. |
| CREATE ROLE / CREATE DATABASE | Not safe to repeat blindly. Inspect existing owner and privileges first. |
| Initial signer/authority schema | Apply once to each fresh dedicated database. Reconcile partial DDL before retry. |
| vault operator init | Never rerun on an initialized Vault. It is a one-time initialization. |
| Vault unseal | After restart, enter the threshold of distinct shares; do not place shares in command arguments. |
| Transit mount / key creation | Inspect existing mounts and key metadata before retrying. Never delete/recreate a key that protects existing envelopes. |
| AppRole SecretID | Treat as a secret. Rotate deliberately, update the Agent input, then verify reauthentication before revoking the old value. |

For migration to another VPS, distinguish a new independent deployment from a restoration. A new deployment gets fresh Vault initialization material, Authority key, transport tokens and AppRole SecretID. To move existing remote wallets, restore the matching Vault storage and signer/authority databases as one coordinated recovery procedure; creating a fresh Transit key is not sufficient.

## Secret handling checklist

Never commit .env, Vault unseal shares, root tokens, AppRole SecretIDs, signer/authority transport tokens, database passwords/configs, Authority private keys, or wallet plaintext. Before publishing a deployment change, inspect the staged diff and Git status for secret files. Keep host-specific runtime configuration outside the repository.
