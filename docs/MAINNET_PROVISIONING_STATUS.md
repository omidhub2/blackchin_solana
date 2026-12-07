# Mainnet provisioning status

Prepared 2026-12-07 (Asia/Tehran). This is infrastructure preparation, not approval to operate with funds.

## Independent application database

- Neon project: `blackchin-mainnet` (`fragrant-shadow-11909590`).
- Region: `aws-us-east-2`; PostgreSQL 18.
- Branch: `mainnet` (`br-orange-mouse-bdk6l1fk`).
- Database: `blackchin_mainnet`.
- Migration owner: `blackchin_mainnet_migrator`. Never use this account in an API runtime.
- Compute configured at 0.25 CU during preparation. Size using measured production workload.
- Current point-in-time history: six hours. Agree recovery targets and configure independent encrypted backups before funding.

This is a fresh project, not a copy of the Devnet branch. Migrations 0001 through 0024 were applied atomically from rollout commit 22093534bec9b408031ea1861be4dec93e6605c7. All 24 version/filename/SHA-256 tuples match repository files. Wallets, HD roots, children and blockchain transaction counts are zero.

Three runtime accounts are provisioned without passwords. PostgreSQL password authentication cannot succeed until credentials are set securely during VPS installation:

| Environment variable | Role | Access |
| --- | --- | --- |
| DATABASE_URL | blackchin_mainnet_control | INHERIT, BYPASSRLS; DML grants from mainnet-application-grants.sql |
| TENANT_DATABASE_URL | blackchin_mainnet_tenant | NOINHERIT, NOBYPASSRLS; blackchin_tenant_runtime membership |
| DEPOSIT_WORKER_DATABASE_URL | blackchin_mainnet_deposit | INHERIT, BYPASSRLS; blackchin_deposit_worker_runtime membership |

The three runtime accounts have no superuser, CREATEDB, CREATEROLE, REPLICATION, database CREATE or public-schema CREATE privilege. RLS is enabled on HD wallets, children and custody operations. The control role cannot write the migration registry. Deposit grants exclude mnemonic columns.

## VPS activation

Follow [the deployment runbook](MAINNET_PRODUCTION_DEPLOYMENT.md). Install one independent custody environment on a dedicated Mainnet host. The existing Devnet host has not been converted.

1. Set unique runtime passwords using interactive psql `\password` under the migration owner, through a protected TLS connection. Retrieve the owner connection through Neon Console; do not paste credentials into chat or commit them.
2. Install direct runtime URLs with `sslmode=verify-full` into protected external environment files. Keep migration credentials outside service environments.
3. Provision fresh local signer and Authority PostgreSQL databases using their repository schemas and separate OS identities. These databases intentionally remain local to the security services; they are not additional application schemas in Neon.
4. Install an independent Vault instance/storage and Transit key, Vault Agent credentials, signer authentication token, Authority authentication token and approval signing key. Configure explicit Mainnet network profiles and canonical genesis.
5. Configure provider HTTPS RPC endpoints for API, signer and Authority. No paid RPC resource has been purchased or provider credential provisioned in this preparation.
6. Configure domain/TLS, Nginx, two independent MFA administrators, withdrawal policies, backup encryption/storage and restore acceptance.
7. Run config-only preflight, then live preflight before activation, then authenticated readiness and acceptance checks exactly as documented in the runbook. Full live preflight requires the deployed RPC, Vault, signer and Authority; it has not run yet.

Do not copy Devnet wallet records, approvals, HMAC secrets, mnemonics or security service databases into this project. Provision fresh Mainnet roots through the independent approval flow after the environment passes acceptance.
