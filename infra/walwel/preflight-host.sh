#!/usr/bin/env bash
# Read-only host inspection. Never prints credentials or key material.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run this inspection with sudo.' >&2; exit 1; }
echo '=== Service state ==='
systemctl is-active blackchin-api blackchin-web blackchin-authority blackchin-signer walwel-api walwel-web || true
echo '=== Current core release ==='
readlink -f /opt/blackchin-production/current
echo '=== Walwel configuration presence ==='
for path in /etc/walwel/api.env /etc/walwel/authority-proof.key; do
  if [[ -f "$path" ]]; then stat -c '%n %U:%G %a' "$path"; else printf 'MISSING %s\n' "$path"; fi
done
echo '=== Listener state ==='
ss -lnt | awk 'NR==1 || $4 ~ /:(3000|3001|3102|3103|9443)$/'
echo '=== TLS certificate ==='
openssl x509 -in /etc/letsencrypt/live/91.239.211.189/fullchain.pem -noout -dates
echo '=== Core database metadata (read-only) ==='
cd /opt/blackchin-production/current
/usr/bin/node --env-file=/etc/blackchin-production/api.env --input-type=module <<'JS'
import pg from 'pg';
const db=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:10000});
try{
  await db.connect();await db.query('BEGIN READ ONLY');
  const identity=(await db.query('SELECT current_database() AS database,current_user AS role')).rows[0];
  const versions=(await db.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(r=>r.version);
  const tenants=(await db.query("SELECT id,tenant_code,status FROM tenants WHERE metadata->>'application'='walwel'")).rows;
  console.log(JSON.stringify({identity,versions,walwelTenants:tenants,network:process.env.SOLANA_NETWORK,signingMode:process.env.WALLET_SIGNING_MODE},null,2));
  await db.query('ROLLBACK');
}catch(error){console.log(JSON.stringify({inspectionFailed:true,code:error.code??'UNAVAILABLE'}));process.exitCode=1;}
finally{await db.end();}
JS
