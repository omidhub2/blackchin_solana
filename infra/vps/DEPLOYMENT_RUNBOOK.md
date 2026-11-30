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

Create two independent owner roles (NOLOGIN), two runtime roles (LOGIN), and two databases:

| Database | Owner role | Runtime OS/database identity |
| --- | --- | --- |
| blackchin_signer | blackchin_signer_owner | blackchin-signer |
| blackchin_authority | blackchin_authority_owner | blackchin-authority |

Use PostgreSQL local peer authentication so each process can connect only as its matching OS identity. Revoke CONNECT from PUBLIC, then grant it only to the corresponding runtime role. Do not give the API user membership in these database roles.

Apply nitro/signer-server/schema.sql to the dedicated signer database as its owner. The signer runtime needs SELECT and INSERT on the four signer tables and UPDATE only on roots, children and requests as required for lifecycle changes, row locking and durable responses. Apply nitro/signer-server/authority-schema.sql to the separate authority database as its owner. The authority runtime needs SELECT and UPDATE(request_hash, capability) only. Approval insertion/revocation belongs to a separate administrator identity, never the API.

The current schema files are initial schemas, not an idempotent migration runner. On a fresh database, apply each once. Before rerunning after an interrupted attempt, inspect pg_database, pg_roles and the target tables. If only part of a bootstrap exists, stop and reconcile it; do not drop a database or role to make a script pass.

## Persistent Vault

The package-generated Vault configuration may bind to 0.0.0.0. Review it before starting the service. A single-host deployment must bind the API listener to loopback only. The signer implementation permits plain HTTP only for a loopback Vault address; any non-loopback Vault endpoint must use HTTPS with a certificate the signer trusts.

The current single-host profile uses persistent file storage at /opt/vault/data and a loopback listener at 127.0.0.1:8200. Restrict the data directory to the Vault service identity (normally mode 0700), enable the file audit device, and confirm with ss that port 8200 is not exposed on a public interface. File storage is durable for a single host but has no Vault HA; loss of both the host and its protected backups can make signer roots unrecoverable.

Initialize Vault once only. With Shamir sealing, the default operational plan is five key shares with a threshold of three. Store the shares separately and offline; do not paste them, the initial root token, or the Agent SecretID into logs, chat, Git, or shell command arguments. After host reboot, enter three distinct shares interactively to unseal. Keep the root token only for bootstrap administration; create least-privilege policies and AppRole credentials, then revoke the root token used for setup.

Enable the Transit secrets engine and create blackchin-envelope as aes256-gcm96 with exportable=false and allow_plaintext_backup=false. Verify the resulting key metadata, including that deletion is disabled. Give only the signer policy access to encrypt/decrypt that named key. The signer must receive its Vault token from the Vault Agent sink, never from the API environment.

The signer policy also needs explicit self-token lookup (read on auth/token/lookup-self) and renewal (update on auth/token/renew-self) for Agent token lifecycle. Do not grant the signer policy mount, key-management, policy-management, or token-creation capabilities.

## Service installation and staged activation

1. Build blackchin-signer-server from the reviewed commit with Cargo's lockfile. Install the binary read-only to service users.
2. Install the signer and authority units only after reviewing User, Group, socket paths, environment-file paths, runtime-directory permissions and resource limits against the actual host.
3. Place the Authority private key, signer and authority transport tokens, database configs, Vault AppRole files and API transport tokens in their documented secret directories with mode 0600. Generate unique values per host; do not store values in Git.
4. Start Vault Agent, then signer, then authority; verify each with systemctl, Unix socket permissions, journal logs and the authenticated health probes. Vault must be unsealed before the Agent and signer can become ready.
5. Keep the API in legacy mode while infrastructure is prepared. Remote API mode requires both working sockets and transport tokens and changes signing behavior for existing standalone wallets. Do not switch the production API merely to test service startup.
6. Only after service isolation, database grants, Transit wrap/unwrap, Agent renewal, independent approvals, backups and a no-broadcast Devnet integration have been verified should the remote API mode be considered.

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
