# Production deployment and release evidence

This procedure promotes reviewed code to a production process layout. It does
not promote Devnet keys or data to Mainnet. Pair it with
[the custody rollout](MAINNET_VAULT_ROLLOUT.md) and
[independent approvals](../nitro/signer-server/AUTHORITY.md).

## Current evidence and scope

The operator reported commit `3d93446`, a responding Devnet API, two roots,
four children and two deposits. Deposit scanner, both reconciliation workers
and webhook scheduling started; deposit reconciliation examined the two known
signatures without a failed run. This does not establish a new withdrawal,
webhook delivery, restore, reboot or Mainnet transfer on the VPS.

The rollout branch adds stricter Mainnet configuration, a non-owner application
identity check, authenticated `/ops/ready`, webhook worker readiness, production
systemd units, an Nginx template and a read-only preflight. Existing migration
files remain byte-for-byte unchanged; no migration 0025 is required by these
changes. New database grants are a deployment operation under the migration
owner, not an API operation.

All repository branches were compared to `3d93446`. The Nitro branch is six
commits behind; all other historical hardening/observability/dashboard branches
are ancestors except the tenant-policy branch (16 commits on its side), sweeper
branch (43), and main (two CodeQL changes). Policy CRUD exists in the current
tree; the sweeper's newer behavior also exists in the current service. Their
different histories are not a reason to merge old migrations or security paths.
Automated sweeping is **not qualified for remote Mainnet custody**: its worker
does not supply the independent remote signer/approval context. All three
sweeper switches must remain false. Native SOL is supported; SPL token custody
is outside this release.

## Inventory before installation

From the reviewed checkout on the VPS, run:

```bash
bash infra/vps/inspect-deployment.sh
```

Record domain/TLS availability, RPC provider, service versions, PostgreSQL
durability and Vault storage/audit/renewal. Never paste `.env`, unit Environment
properties, shell environments or full Nginx configuration into chat.

## Isolate Mainnet

These unit and bootstrap paths describe **one custody environment per host**.
Rehearse the production process layout on the current Devnet VPS first. Use a
fresh dedicated host for Mainnet with independent OS accounts, signer and
authority databases, persistent Vault, AppRole, Transit key and Authority key.
Do not install these units over a running Devnet environment as a network switch.
Running both environments on one host requires a separate reviewed set of unit
names, identities, paths, ports, PostgreSQL roles, sockets and Vault instances;
the supplied bootstrap scripts do not provide that isolation automatically.
Vault namespaces require a supporting Vault edition; a fresh separate persistent
instance works without namespaces.

Create an empty Mainnet application database in its own Neon project/branch
boundary with new credentials. Do not fork Devnet data and then relabel roots.
Run all repository migrations using a separate migration owner. Preserve its
credentials outside runtime env files.

Provision three distinct logins:

| Login | Attributes and grants |
| --- | --- |
| Control plane | LOGIN INHERIT BYPASSRLS, NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION; no ownership, CREATE, TRUNCATE or migration writes. Apply the script below. |
| Tenant | LOGIN NOINHERIT NOBYPASSRLS, no elevated attributes; membership only in `blackchin_tenant_runtime`. |
| Deposit worker | LOGIN INHERIT BYPASSRLS, no elevated attributes; membership only in `blackchin_deposit_worker_runtime`. |

All connections must target the same database, use different usernames and
`sslmode=verify-full`. The preflight accepts Neon pooled/direct hostname pairs.
Set passwords through the provider's protected credential workflow or interactive
`psql \password`; never put passwords in command arguments or source files.

As the migration owner, supply the new control login name (not a password):

```bash
psql -X -v ON_ERROR_STOP=1 -v control_login=YOUR_MAINNET_CONTROL_LOGIN \
  -f infra/vps/mainnet-application-grants.sql
```

Supply the migration connection through a protected libpq service/PGPASS file.
The grants script operates only on the database to which psql is connected.
Confirm `current_database()` first. It removes PUBLIC CREATE on that dedicated
database's public schema. Preflight rejects inherited ownership and DDL rights.
Review role memberships and grants again after every future migration.

Use the existing host bootstrap runbook for fresh security identities; set the
explicit profiles from `infra/vps/mainnet-signer.env.example` and
`mainnet-authority.env.example` **before** starting the new security services.
The bootstrap defaults are Devnet. Fresh signer DBs use `schema.sql`; existing
Devnet signer databases require the explicit network-profile schema migration
with the signer stopped before testing the new binary. Never change root network
values. Pin the new Authority public key in the new Signer configuration.

## Build and install the application release

Build on Linux as an unprivileged user from the exact clean reviewed commit:

Use the Node major pinned in `.node-version` (24). The dependency graph requires
Node 22 or newer; Node 20 is no longer a supported application runtime. Confirm
that the systemd executable `/usr/bin/node` points to the reviewed installation.

```bash
bash scripts/build-production-release.sh
```

The artifact contains tracked source, locked dependencies and a production Next
build. It does not contain `.git` or runtime `.env`; keep the printed SHA-256
and commit in the release record. Build output is ignored under `dist/`.
Backend tests and CI must pass before deployment. Rust release binaries and the
independent Authority runtime must be built/installed from the **same commit**
using the security service runbook; the application artifact does not update
`/opt/blackchin` or either security service automatically.

On the VPS, create the dashboard identity once if absent:

```bash
id blackchin-web || sudo useradd --system --no-create-home --shell /usr/sbin/nologin blackchin-web
```

As root, extract the verified artifact into a **new** directory named by its full
commit under `/opt/blackchin-production/releases/`. Verify `DEPLOYED_COMMIT` and
artifact SHA-256; make the release root-owned and readable/executable to service
users. Do not replace an existing release directory. Create
`apps/wallet-web/.next/cache` owned by `blackchin-web:blackchin-web` mode 0700;
all other release files remain unwritable by runtime users. Set
`/opt/blackchin-production/current` to the reviewed release. Retain the previous
release and symlink target for rollback.

Create `/etc/blackchin-production` as root:blackchin mode 0750. Install
`api.env` and `api-remote.env` as root:blackchin mode 0640. Use the Mainnet
examples only for the fresh Mainnet host. For the Devnet rehearsal, retain the
actual Devnet database/keys/network and use the existing protected transport
file; enable production cookies/MFA only with working HTTPS and enrollment.
Service env files use simple `KEY=value` entries, no shell expansion. Do not
place the migration password, Signer DB credentials, Authority private key or
Vault token in the API files. Dashboard receives none of these env files.

Create at least two independent admins for destination approval, enroll **every**
active operator's TOTP using `scripts/enroll-dashboard-mfa.mjs` and revoke old
sessions. Load the new application env with Node `--env-file`; do not run the
enrollment against the old Devnet database. Use mode-0600 enrollment inputs and
remove them after verification. Do not type passwords or MFA seeds in argv.

Install `infra/vps/blackchin-api.service` and `blackchin-web.service` in
`/etc/systemd/system/`. Verify `/usr/bin/node`, filesystem permissions and group
membership. Run `systemd-analyze verify` on both units and `systemctl daemon-reload`.
Stop the old API/web tmux processes gracefully and confirm ports 3000/3001 are
free **before** starting systemd. Avoid two worker deployments on the same DB.
Then start/enable the API and dashboard units. A config error fails startup;
Mainnet runtime never uses an owner database login.

Use `nginx-wallet.conf.example` with the actual domain and existing certificate.
Run `nginx -t` before reload. Only Nginx exposes 80/443; API, Next, PostgreSQL and
Vault remain private. Mainnet API binding is loopback. `API_TRUSTED_PROXIES`
must match the actual proxy peers; the example overwrites forwarding headers
and trusts only loopback, preserving per-client login limits. If another proxy
such as Cloudflare is used, configure its verified source ranges and real-IP
processing deliberately before trusting client headers.

## Readiness and acceptance

Run as the API identity with the two protected application files loaded:

```bash
node --env-file=/etc/blackchin-production/api.env \
  --env-file=/etc/blackchin-production/api-remote.env \
  scripts/mainnet-preflight.mjs --config-only

node --env-file=/etc/blackchin-production/api.env \
  --env-file=/etc/blackchin-production/api-remote.env \
  scripts/mainnet-preflight.mjs --before-activation --readiness
```

Preflight is read-only: it checks config, migration checksums, database identities,
network contamination, two enrolled admins/all active operators, optional frozen
withdrawal policies, canonical RPC genesis, authenticated Signer/Authority health
and optionally the protected API readiness endpoint. It prints only named boolean
checks, never URLs, credentials or raw database/RPC errors. It cannot prove Vault
backup validity, new key provenance, TLS/MFA browser behavior or a chain transfer.
`--config-only` does not connect to databases or RPC. Exit 0 means the selected
checks passed; any failed check exits 1. This CLI intentionally rejects Devnet.
For Devnet, use `/ops/ready` with the platform key through a local protected probe.

Record these target-host results before enabling Mainnet custody for customers:

1. Deployed commits for API, dashboard, Signer and Authority agree; migration
   checksums and runtime privilege checks pass.
2. HTTPS login/MFA, CSRF and role restrictions work; old sessions are rejected.
3. Devnet root provisioning and child batches use independent approvals and
   unique indexes. Freeze/archive, concurrent requests and interrupted retries
   behave as documented. Verify tenant isolation using separate credentials.
4. Deposit, exact approved withdrawal, finality, idempotent retry and signed
   webhook receipt agree across DB, RPC, Signer intent and Authority history.
5. Database/RPC/Vault/security-service interruptions preserve uncertain intents;
   restart and reboot restore workers and authenticated readiness.
6. Monitoring scrapes protected metrics locally. Load custody alert rules plus
   host/disk, clock-sync, TLS-expiry, Vault sealed/renewal and backup-age alerts.
   Record a delivered test notification; metrics alone are not monitoring.
7. Coordinated encrypted backups restore on an isolated host, with consumed
   approvals/nonces/intents retained and no broadcast capability during restore.
   See recovery procedure below.
8. Operator approves exact Mainnet source/destination/amount/fee and independent
   Authority approval. Only then unfreeze the controlled test tenant and perform
   the small transfer. Record signature, finalized evidence, retry identity and
   webhook signature. Keep other policies frozen until evidence review.

## Coordinated recovery and rollback

Quiesce API mutations and stop API workers, Signer and Authority. Record exact
commits/schema histories and checkpoint times. Capture a consistent application
DB backup, each local security DB including **all** intent/nonce/approval history,
Vault persistent storage and required configuration/key material. For file-backed
Vault, take a cold storage copy after Vault/Agent are stopped; preserve ownership
and permissions. Hold unseal shares and backup encryption material separately.
For Raft storage use its supported snapshot workflow instead. Encrypt backups,
checksum them, move them off-host and record the recovery checkpoint. Do not
restart signing until every required component is captured or the failed backup
attempt is explicitly abandoned with its state recorded.

Restore into isolated networks first; keep API mutations, external webhooks and
chain broadcast unavailable. Restore the matching Vault store, Authority key/DB,
Signer DB and application DB together. Unseal via separate share holders, then
compare root/child addresses and lifecycle state, consumed approvals, nonces,
signed intents and application reservations. Rehearse a response-lost withdrawal
using `lookup-intent` authorization; keep holds until evidence is resolved. Enable
read-only RPC reconciliation deliberately after proving isolation. Record actual
RPO/RTO and reconciliation outcomes, not merely successful dump restoration.

For an application-code rollback, stop new workers, restore the previous release
symlink and deploy only code compatible with the **current** schema and durable
intent state. Never run pre-lease webhook workers after 0021. Do not roll back
only a database, Vault or nonce/approval history while live signing continues.
If the coordinated checkpoint is incomplete, freeze withdrawals and investigate.
