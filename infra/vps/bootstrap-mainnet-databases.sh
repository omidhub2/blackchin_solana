#!/usr/bin/env bash
# One-time creation of fresh Mainnet security databases on an existing Devnet host.
# Runtime OS identities stay the same; databases and object owners are independent.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
for tool in psql runuser systemctl; do command -v "$tool" >/dev/null; done
for unit in blackchin-signer blackchin-authority; do
  if systemctl is-active --quiet "$unit"; then
    echo "Stop $unit before provisioning." >&2; exit 1
  fi
done
for account in blackchin-signer blackchin-authority blackchin; do id "$account" >/dev/null; done
for file in schema.sql authority-schema.sql; do
  [[ -r "$REPO_ROOT/nitro/signer-server/$file" ]] || exit 1
done
cd /tmp
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d postgres <<'SQL'
DO $check$
BEGIN
  IF current_setting('fsync') <> 'on' OR current_setting('full_page_writes') <> 'on' THEN
    RAISE EXCEPTION 'PostgreSQL durability settings must be enabled';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datname IN
      ('blackchin_signer_mainnet','blackchin_authority_mainnet'))
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN
      ('blackchin_signer_mainnet_owner','blackchin_authority_mainnet_owner')) THEN
    RAISE EXCEPTION 'Mainnet database or owner already exists; inspect partial/provisioned state, do not drop it';
  END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('blackchin-signer','blackchin-authority')) <> 2 THEN
    RAISE EXCEPTION 'Existing peer runtime roles are required';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('blackchin-signer','blackchin-authority')
    AND (NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls))
    OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
      WHERE r.rolname IN ('blackchin-signer','blackchin-authority')) THEN
    RAISE EXCEPTION 'Runtime roles must have no elevated attributes or role memberships';
  END IF;
END $check$;
CREATE ROLE blackchin_signer_mainnet_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE blackchin_authority_mainnet_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE blackchin_signer_mainnet OWNER blackchin_signer_mainnet_owner;
CREATE DATABASE blackchin_authority_mainnet OWNER blackchin_authority_mainnet_owner;
REVOKE ALL ON DATABASE blackchin_signer_mainnet FROM PUBLIC;
REVOKE ALL ON DATABASE blackchin_authority_mainnet FROM PUBLIC;
GRANT CONNECT ON DATABASE blackchin_signer_mainnet TO "blackchin-signer";
GRANT CONNECT ON DATABASE blackchin_authority_mainnet TO "blackchin-authority";
SQL

# Feed schema through stdin so postgres does not need access to the builder's home.
{
  printf '%s\n' 'BEGIN;' 'SET ROLE blackchin_signer_mainnet_owner;'
  cat "$REPO_ROOT/nitro/signer-server/schema.sql"
  printf '\n%s\n' 'RESET ROLE;'     'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'     'GRANT USAGE ON SCHEMA public TO "blackchin-signer";'     'GRANT SELECT, INSERT ON signer_roots, signer_children, signer_requests, signer_intents TO "blackchin-signer";'     'GRANT UPDATE ON signer_roots, signer_children, signer_requests TO "blackchin-signer";' 'COMMIT;'
} | runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d blackchin_signer_mainnet
{
  printf '%s\n' 'BEGIN;' 'SET ROLE blackchin_authority_mainnet_owner;'
  cat "$REPO_ROOT/nitro/signer-server/authority-schema.sql"
  printf '\n%s\n' 'RESET ROLE;'     'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'     'GRANT USAGE ON SCHEMA public TO "blackchin-authority";'     'GRANT SELECT ON signer_authority_approvals TO "blackchin-authority";'     'GRANT UPDATE (request_hash, capability) ON signer_authority_approvals TO "blackchin-authority";' 'COMMIT;'
} | runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d blackchin_authority_mainnet

runuser -u blackchin-signer -- psql -X -v ON_ERROR_STOP=1 -h /run/postgresql -d blackchin_signer_mainnet   -c 'SELECT current_user,current_database(),(SELECT count(*) FROM signer_roots) AS roots,(SELECT count(*) FROM signer_intents) AS intents;'
runuser -u blackchin-authority -- psql -X -v ON_ERROR_STOP=1 -h /run/postgresql -d blackchin_authority_mainnet   -c 'SELECT current_user,current_database(),(SELECT count(*) FROM signer_authority_approvals) AS approvals;'
for account in blackchin blackchin-authority; do
  if runuser -u "$account" -- psql -X -w -h /run/postgresql -d blackchin_signer_mainnet -c 'SELECT 1' >/dev/null 2>&1; then
    echo "Unexpected signer DB access: $account" >&2; exit 1
  fi
done
for account in blackchin blackchin-signer; do
  if runuser -u "$account" -- psql -X -w -h /run/postgresql -d blackchin_authority_mainnet -c 'SELECT 1' >/dev/null 2>&1; then
    echo "Unexpected Authority DB access: $account" >&2; exit 1
  fi
done
echo 'Fresh Mainnet security databases ready; peer access verified; API and cross-service access denied.'
echo 'Runtime connection files still require explicit Mainnet database configuration. No service started.'
