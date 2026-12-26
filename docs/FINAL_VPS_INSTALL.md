# Final: complete source and VPS installation

Branch `final` contains the complete monorepo: Solana core, operator dashboard,
Walwel, EVM (BNB/Ethereum/Polygon), TRON, TON, schemas, custody services,
Vault integration, API clients, tests and deployment tools. It is not a patch-only branch.
The original `multi_core` branch is preserved. DOGE was paused by the operator;
its experimental files do not mean a live DOGE network exists.

## What was actually running

See `deployment/live-source/manifest.json` for the dated read-only systemd/source
inventory and content hashes. `blobs/<sha256>` stores differing public source versions;
unchanged files come from the manifest's `baselineCommit`. These are evidence,
not executable overlays to apply blindly. The root source includes newer TON work.
At capture, Solana, BSC, Ethereum, TRON, Polygon and Walwel ran; TON was not active.
A green worker alone does not establish that its deposit backlog is caught up.
Compiled binaries, installed dependencies, credentials and database data are not
committed. The inventory covers tracked public source paths present in releases;
it is not a disk-image or a claim that arbitrary untracked host files were audited.

## Obtain the full project on a new VPS

Use Ubuntu 24.04 x86_64, PostgreSQL 16, Node 24 (the source host used 24.22.3),
nginx, Rust/Cargo and the same Vault version/storage backend as the old host.
Allow HTTPS and restricted administration only; keep PostgreSQL, Vault, signer,
Authority and network APIs private. Walwel currently uses HTTPS port 9443.

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates build-essential pkg-config libssl-dev python3 nginx postgresql-16 postgresql-client-16 age rsync
# Install Node 24 and Rust/Cargo from their official distribution, then verify:
node --version
npm --version
cargo --version
psql --version
# Install Vault matching `vault version` on the source; do not initialize it on a restore target.
git clone --branch final --single-branch https://github.com/omidhub2/blackchin_solana.git blackchin-final
cd blackchin-final
git rev-parse HEAD
# Use the exact reviewed commit printed above for a reproducible build.
bash scripts/build-final-release.sh "$(git rev-parse HEAD)"
sha256sum dist/blackchin-final-*.tar.gz
```

This builds all runtimes, both frontends and the Rust signer. It does not configure
identities, create a wallet, send funds or start services. It needs download access,
adequate build disk and memory. It has not been run end-to-end on a clean new VPS
as part of this source publication. Do not treat legacy `deploy-*.py` upgrade tools
as fresh-host installers: several require existing protected configuration and
specific earlier releases. They intentionally stop on unexpected state.

## Recommended path: migrate this existing instance

For the same funded wallets and login identities, migrate the existing instance
rather than creating replacement roots. Local PostgreSQL is already used; Neon
is not required. Preserve **all** local application, signer and Authority databases,
PG role definitions, Vault persistent storage and key access, systemd overrides,
network registries, private identities, wallet/tenant mappings and TLS configuration.
Current Solana core database is `blackchin_core_local`; effective credentials are
in `/etc/blackchin-production/local-core.env`. Old `api.env` can still contain stale
Neon URLs; do not remove the effective local override when restoring.

### 1. Prepare encryption on your own secure machine

```bash
age-keygen -o blackchin-backup-identity.txt
# Keep this identity offline; copy ONLY its printed age1... public recipient to VPS.
```

### 2. Capture the old host (maintenance required)

Before capture, use `sudo systemctl cat vault` and the referenced Vault HCL to
verify its persistent storage path. The helper covers `/opt` (including
`/opt/vault/data`) and existing `/var/lib/vault` or `/var/lib/hashicorp/vault`.
If storage is elsewhere, extend the reviewed path list before capture. External
Vault storage requires its own consistent backup. Keep unseal shares separately.

```bash
cd ~/blackchin-final
sudo apt-get install -y age
sudo python3 scripts/backup-final-instance.py --recipient age1YOUR_PUBLIC_RECIPIENT --output /var/backups/blackchin-final.age
# Above is a plan only. The next command pauses running application/Vault services,
# dumps all local PostgreSQL databases/roles and encrypts the configuration/releases.
sudo python3 scripts/backup-final-instance.py --recipient age1YOUR_PUBLIC_RECIPIENT --output /var/backups/blackchin-final.age --maintenance
sudo sha256sum /var/backups/blackchin-final.age
```

Copy the encrypted archive to the new host using your restricted administrative
transfer method. The helper restarts Vault in a finally block. When Vault is included, application
services remain stopped: unseal Vault privately, start Agents, then restart the
listed application services in dependency order and verify readiness on the old host. It does not back up unrelated PostgreSQL clients
consistently if they keep writing; use a dedicated cluster or stop those clients.
It includes private material inside encryption, so never commit the archive or
its decryption identity. A backup is not considered proven until restored and tested.

### 3. Restore on an isolated new host

Keep the old instance available for rollback, but never run two scanners/signers
against a cloned production identity while cutting over. Keep new wallet services
and nginx stopped and public routes/firewall closed during restoration.

```bash
sudo systemctl stop nginx
sudo install -d -m 0700 /var/tmp/blackchin-restore
sudo bash -o pipefail -c 'umask 077; age -d -i /root/blackchin-backup-identity.txt /root/blackchin-final.age | tar --acls --xattrs --numeric-owner -xzf - -C /var/tmp/blackchin-restore'
sudo test -s /var/tmp/blackchin-restore/postgres.sql
sudo test -s /var/tmp/blackchin-restore/active-units.json
```

Do **not** copy all of the archived `/etc` over the new host. It contains old machine
identity, network settings and SSH keys. Complete these host-specific steps first:

1. Compare archived `etc/passwd` and `etc/group` with the target. Recreate application
   and Vault service groups/users with their original numeric IDs, supplementary
   groups and home paths. Resolve any UID/GID conflict before copying owned files;
   never replace the target's passwd/shadow wholesale.
2. Restore the archived `opt/` tree at `/opt/` using numeric ownership. This preserves
   every effective release, old signer executable and symlink; replacing everything
   with the latest release would silently change tested runtime behavior.
3. Restore only application directories under `/etc`: `blackchin*`, `walwel`, Vault
   configuration, relevant systemd units/drop-ins and nginx sites/snippets/cert paths.
   Inspect actual archived names. Preserve owners, modes, ACLs and symlink targets.
4. Install the same Vault binary and restore its configured persistent data directory
   with correct ownership. Do not run `vault operator init` on restored storage.
5. Restore local PostgreSQL into an **empty dedicated cluster**, using PG16. The dump
   contains `--clean` statements; never run it on a target with unrelated databases.

After the identity checks and selected configuration restoration:

```bash
sudo rsync -aHAX --numeric-ids /var/tmp/blackchin-restore/opt/ /opt/
# On an EMPTY dedicated PostgreSQL cluster only:
sudo bash -o pipefail -c 'runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d postgres < /var/tmp/blackchin-restore/postgres.sql'
sudo systemctl daemon-reload
sudo nginx -t
```

The full pg_dumpall includes existing `postgres` role/database statements; PG16 may
report an already-existing bootstrap role/database. Resolve that specific conflict
in a root-only copy of the dump before running with ON_ERROR_STOP. Do not suppress
all restore errors. Check database owners and grants after restore.

Restore `pg_hba.conf`/`pg_ident.conf` **rules** after comparing target paths and PG16
cluster settings; preserve exact peer mappings for private service identities.
Reissue/restore the PostgreSQL TLS certificate and trust chain. The old local URL
uses the old VPS hostname with `sslmode=verify-full` and a loopback hosts mapping.
Update it to a hostname that matches the target certificate and local mapping.
Do not weaken TLS verification. Update public nginx hostname/IP, HTTPS certificate,
origin/CORS values and webhook URLs to the new host, preserving API credentials.

Start Vault, unseal using existing shares through your private administrative
procedure, and start Vault Agents first. Then start signer/Authority/private identity
services, network APIs/workers, core API, Walwel API and finally frontends/nginx.
`active-units.json` is the authoritative old active-service list; it must not be used
for a blind simultaneous startup before these prerequisites are checked.

### 4. Acceptance and cutover

Verify before opening public traffic:

- Login with the existing password and Authenticator; user/tenant mappings preserved.
- Authenticated signer/Authority health for each network and independent Vault key ACLs.
- API readiness and scanner cursor/finality progress without resetting/skipping history.
- Wallet addresses and balances match old public addresses; no new roots are substituted.
- Assets, one USD policy per tenant/network where applicable, approved destinations,
  corporate second-admin review and Walwel user-MFA behavior unchanged.
- Dashboard/Walwel HTTPS 200, correct network menus, signed webhook test delivery.
- Pending transfers reconciled before enabling new withdrawals. Keep withdrawals
  disabled during validation; a successful health probe does not authorize a payment.

Only then move DNS/traffic, enable the intended services on boot and retire the old
instance. Keep the encrypted backup and old instance until a restore test succeeds.
Root restore material in `/var/tmp/blackchin-restore` must remain mode 0700 and be
removed under the administrator's retention procedure after validation.

## Completely fresh instance, with new identities

The source contains bootstrap building blocks, not one verified universal installer.
Use `infra/vps/DEPLOYMENT_RUNBOOK.md` for the initial Solana/Vault/Rust identities,
`infra/vps/bootstrap-local-databases.sh` for private databases and the environment
examples under `infra/vps`. New local business DB creation uses `scripts/migrate.js up`;
provision the isolated owner/runtime roles and grants before starting APIs. The local
migration helpers in `scripts/prepare-local-core-db.py` / `activate-local-core.py`
are specifically for converting the old configured host (including its 30-migration
baseline), **not** a fresh install command sequence.

Network-specific definitions are in `services/evm`, `services/tron`, `services/ton`
and `infra/evm`; Walwel account schema/installer is under `infra/walwel` and its
migration runner is `scripts/walwel-migrate.mjs`. Each network needs its own
business/signer/Authority DBs, OS identities, Vault Transit key, Agent policy,
RPC credentials and scanner starting history. Follow their READMEs and validation
checks; Mainnet execution must stay disabled until validated. Fresh installation
requires completing and testing that provisioning integration; this document does
not claim that cloning `final` alone gives a ready production server.
