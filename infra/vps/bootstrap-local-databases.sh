#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash infra/vps/bootstrap-local-databases.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
API_OS_USER="${BLACKCHIN_API_USER:-blackchin}"
SIGNER_SCHEMA="$REPO_ROOT/nitro/signer-server/schema.sql"
AUTHORITY_SCHEMA="$REPO_ROOT/nitro/signer-server/authority-schema.sql"

for tool in psql pg_isready runuser; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "Required tool is missing: $tool" >&2
    exit 1
  }
done

for account in blackchin-signer blackchin-authority "$API_OS_USER"; do
  id "$account" >/dev/null 2>&1 || {
    echo "Required OS account is missing: $account" >&2
    exit 1
  }
done

[[ -r "$SIGNER_SCHEMA" && -r "$AUTHORITY_SCHEMA" ]] || {
  echo "Signer or authority schema file is missing from this checkout." >&2
  exit 1
}

pg_isready -h /run/postgresql >/dev/null || {
  echo "The local PostgreSQL cluster is not accepting Unix-socket connections." >&2
  exit 1
}

durability="$(runuser -u postgres -- psql -XAtq -v ON_ERROR_STOP=1 -d postgres \
  -c "SELECT current_setting('fsync') || ':' || current_setting('full_page_writes')")"
[[ "$durability" == "on:on" ]] || {
  echo "Expected fsync=on and full_page_writes=on; found $durability" >&2
  exit 1
}

runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d postgres <<'SQL'
DO $bootstrap$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blackchin_signer_owner') THEN
    EXECUTE 'CREATE ROLE blackchin_signer_owner NOLOGIN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blackchin-signer') THEN
    EXECUTE 'CREATE ROLE "blackchin-signer" LOGIN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blackchin_authority_owner') THEN
    EXECUTE 'CREATE ROLE blackchin_authority_owner NOLOGIN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blackchin-authority') THEN
    EXECUTE 'CREATE ROLE "blackchin-authority" LOGIN';
  END IF;
END
$bootstrap$;

ALTER ROLE blackchin_signer_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
ALTER ROLE "blackchin-signer" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD NULL;
ALTER ROLE blackchin_authority_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
ALTER ROLE "blackchin-authority" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD NULL;

DO $bootstrap$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_database
    WHERE datname = 'blackchin_signer'
      AND pg_get_userbyid(datdba) <> 'blackchin_signer_owner'
  ) THEN
    RAISE EXCEPTION 'Existing blackchin_signer database has an unexpected owner; inspect it manually';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_database
    WHERE datname = 'blackchin_authority'
      AND pg_get_userbyid(datdba) <> 'blackchin_authority_owner'
  ) THEN
    RAISE EXCEPTION 'Existing blackchin_authority database has an unexpected owner; inspect it manually';
  END IF;
END
$bootstrap$;

SELECT format('CREATE DATABASE %I OWNER %I', 'blackchin_signer', 'blackchin_signer_owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'blackchin_signer')
\gexec
SELECT format('CREATE DATABASE %I OWNER %I', 'blackchin_authority', 'blackchin_authority_owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'blackchin_authority')
\gexec

REVOKE CONNECT ON DATABASE blackchin_signer FROM PUBLIC;
GRANT CONNECT ON DATABASE blackchin_signer TO "blackchin-signer";
REVOKE CONNECT ON DATABASE blackchin_authority FROM PUBLIC;
GRANT CONNECT ON DATABASE blackchin_authority TO "blackchin-authority";
SQL

apply_initial_schema() {
  local database="$1"
  local owner_role="$2"
  local schema_file="$3"
  local expected_names="$4"
  local expected_count="$5"
  local existing_count

  existing_count="$(runuser -u postgres -- psql -XAtq -v ON_ERROR_STOP=1 -d "$database" \
    -c "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = ANY ('$expected_names'::text[])")"

  if [[ "$existing_count" == "$expected_count" ]]; then
    echo "Initial schema already present in $database; leaving table definitions unchanged."
    return
  fi
  if [[ "$existing_count" != "0" ]]; then
    echo "Partial initial schema detected in $database ($existing_count of $expected_count tables). Inspect it manually; no schema was applied." >&2
    return 1
  fi

  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d "$database" <<SQL
BEGIN;
SET ROLE "$owner_role";
\i $schema_file
RESET ROLE;
COMMIT;
SQL
}

apply_initial_schema \
  blackchin_signer \
  blackchin_signer_owner \
  "$SIGNER_SCHEMA" \
  '{signer_roots,signer_requests,signer_children,signer_intents}' \
  4

apply_initial_schema \
  blackchin_authority \
  blackchin_authority_owner \
  "$AUTHORITY_SCHEMA" \
  '{signer_authority_approvals}' \
  1

runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d blackchin_signer <<'SQL'
GRANT USAGE ON SCHEMA public TO "blackchin-signer";
GRANT SELECT, INSERT ON signer_roots, signer_children, signer_requests, signer_intents TO "blackchin-signer";
GRANT UPDATE ON signer_roots, signer_children, signer_requests TO "blackchin-signer";
SQL

runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d blackchin_authority <<'SQL'
GRANT USAGE ON SCHEMA public TO "blackchin-authority";
GRANT SELECT ON signer_authority_approvals TO "blackchin-authority";
GRANT UPDATE (request_hash, capability) ON signer_authority_approvals TO "blackchin-authority";
SQL

signer_identity="$(runuser -u blackchin-signer -- psql -XAtq -h /run/postgresql -d blackchin_signer -c 'SELECT current_user || chr(9) || current_database()')"
authority_identity="$(runuser -u blackchin-authority -- psql -XAtq -h /run/postgresql -d blackchin_authority -c 'SELECT current_user || chr(9) || current_database()')"

[[ "$signer_identity" == $'blackchin-signer\tblackchin_signer' ]] || {
  echo "Signer peer-authentication check failed." >&2
  exit 1
}
[[ "$authority_identity" == $'blackchin-authority\tblackchin_authority' ]] || {
  echo "Authority peer-authentication check failed." >&2
  exit 1
}

if runuser -u "$API_OS_USER" -- psql -XAtq -h /run/postgresql -d blackchin_signer -c 'SELECT 1' >/dev/null 2>&1; then
  echo "Security check failed: API OS identity can connect to signer database." >&2
  exit 1
fi
if runuser -u blackchin -- psql -XAtq -h /run/postgresql -d blackchin_authority -c 'SELECT 1' >/dev/null 2>&1; then
  echo "Security check failed: API OS identity can connect to authority database." >&2
  exit 1
fi

echo "Local signer and authority databases are ready."
echo "Signer peer identity: $signer_identity"
echo "Authority peer identity: $authority_identity"
echo "API database access: denied for both security databases"
