#!/usr/bin/env bash
set -euo pipefail
# Fresh Mainnet identities. Public RPC is a bootstrap default; configure the provider before acceptance.

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash infra/vps/bootstrap-mainnet-identities.sh" >&2
  exit 1
fi

for tool in openssl node install chown chmod stat runuser psql getent mktemp tail; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required tool is missing: $tool" >&2; exit 1; }
done
[[ -x /opt/blackchin/bin/blackchin-signer-server && -f /opt/blackchin/DEPLOYED_COMMIT ]] || {
  echo "Install the root-owned security service release first." >&2
  exit 1
}
for account in blackchin blackchin-signer blackchin-authority; do
  id "$account" >/dev/null 2>&1 || { echo "Required OS account is missing: $account" >&2; exit 1; }
done
for group in blackchin-signer-rpc blackchin-authority-rpc; do
  getent group "$group" >/dev/null || { echo "Required OS group is missing: $group" >&2; exit 1; }
done
[[ -s /run/blackchin-vault-agent/token ]] || {
  echo "Vault Agent token sink is missing; start and verify Vault Agent first." >&2
  exit 1
}

FILES=(
  /etc/blackchin/signer.env
  /etc/blackchin/authority.env
  /etc/blackchin/api-remote.env
  /etc/blackchin-signer/transport-token
  /etc/blackchin-signer/database.conf
  /etc/blackchin-authority/transport-token
  /etc/blackchin-authority/database.json
  /etc/blackchin-authority/signing-key.pem
)
for path in "${FILES[@]}"; do
  if [[ -e "$path" ]]; then
    echo "Configuration already exists at $path. Inspect it manually; no files were replaced." >&2
    exit 1
  fi
done

signer_db="$(runuser -u blackchin-signer -- psql -XAtq -h /run/postgresql -d blackchin_signer_mainnet -c 'SELECT 1')"
authority_db="$(runuser -u blackchin-authority -- psql -XAtq -h /run/postgresql -d blackchin_authority_mainnet -c 'SELECT 1')"
[[ "$signer_db" == "1" && "$authority_db" == "1" ]] || {
  echo "Signer or authority database peer connection failed." >&2
  exit 1
}

TMP_DIR="$(mktemp -d /run/blackchin-security-bootstrap.XXXXXX)"
cleanup() { rm -rf -- "$TMP_DIR"; }
trap cleanup EXIT
umask 077

openssl genpkey -algorithm Ed25519 -out "$TMP_DIR/signing-key.pem"
openssl pkey -in "$TMP_DIR/signing-key.pem" -pubout -out "$TMP_DIR/signing-public.pem"
openssl pkey -pubin -in "$TMP_DIR/signing-public.pem" -outform DER | tail -c 32 > "$TMP_DIR/public-key.raw"
[[ "$(stat -c '%s' "$TMP_DIR/public-key.raw")" == "32" ]] || {
  echo "Could not derive a valid Ed25519 public key." >&2
  exit 1
}
authority_public_key="$(node - "$TMP_DIR/public-key.raw" <<'NODE'
const fs = require('node:fs');
const bytes = fs.readFileSync(process.argv[2]);
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
let value = 0n;
for (const byte of bytes) value = (value << 8n) | BigInt(byte);
let encoded = '';
while (value > 0n) {
  const remainder = Number(value % 58n);
  value /= 58n;
  encoded = alphabet[remainder] + encoded;
}
for (const byte of bytes) {
  if (byte !== 0) break;
  encoded = '1' + encoded;
}
process.stdout.write(encoded);
NODE
)"
[[ -n "$authority_public_key" ]] || { echo "Authority public key encoding failed." >&2; exit 1; }

signer_token="$(openssl rand -hex 32)"
authority_token="$(openssl rand -hex 32)"
[[ "${#signer_token}" -eq 64 && "${#authority_token}" -eq 64 ]] || {
  echo "Secure random token generation failed." >&2
  exit 1
}

install -d -o root -g blackchin -m 0750 /etc/blackchin
install -d -o blackchin-signer -g blackchin-signer-rpc -m 0700 /etc/blackchin-signer
install -d -o blackchin-authority -g blackchin-authority-rpc -m 0700 /etc/blackchin-authority

printf '%s\n' "$signer_token" > "$TMP_DIR/signer-token"
printf '%s\n' "$authority_token" > "$TMP_DIR/authority-token"
printf '%s\n' 'host=/run/postgresql dbname=blackchin_signer_mainnet user=blackchin-signer connect_timeout=3 application_name=blackchin-signer' > "$TMP_DIR/signer-database.conf"
cat > "$TMP_DIR/authority-database.json" <<'JSON'
{"host":"/run/postgresql","database":"blackchin_authority_mainnet","user":"blackchin-authority","connectionTimeoutMillis":3000,"application_name":"blackchin-authority"}
JSON

install -o blackchin-signer -g blackchin-signer-rpc -m 0600 "$TMP_DIR/signer-token" /etc/blackchin-signer/transport-token
install -o blackchin-signer -g blackchin-signer-rpc -m 0600 "$TMP_DIR/signer-database.conf" /etc/blackchin-signer/database.conf
install -o blackchin-authority -g blackchin-authority-rpc -m 0600 "$TMP_DIR/authority-token" /etc/blackchin-authority/transport-token
install -o blackchin-authority -g blackchin-authority-rpc -m 0600 "$TMP_DIR/authority-database.json" /etc/blackchin-authority/database.json
install -o blackchin-authority -g blackchin-authority-rpc -m 0600 "$TMP_DIR/signing-key.pem" /etc/blackchin-authority/signing-key.pem
cat > /etc/blackchin/signer.env <<EOF
SIGNER_SOLANA_NETWORK=mainnet-beta
MAINNET_CUSTODY_ENABLED=true
SIGNER_SOCKET_PATH=/run/blackchin-signer/sign.sock
SIGNER_TOKEN_FILE=/etc/blackchin-signer/transport-token
SIGNER_DATABASE_CONFIG_FILE=/etc/blackchin-signer/database.conf
SIGNER_AUTHORITY_PUBLIC_KEY=$authority_public_key
VAULT_ADDR=http://127.0.0.1:8200
VAULT_SIGNER_TOKEN_FILE=/run/blackchin-vault-agent/token
EOF
cat > /etc/blackchin/authority.env <<'EOF'
AUTHORITY_SOLANA_NETWORK=mainnet-beta
MAINNET_CUSTODY_ENABLED=true
AUTHORITY_SOCKET_PATH=/run/blackchin-authority/authority.sock
AUTHORITY_TOKEN_FILE=/etc/blackchin-authority/transport-token
AUTHORITY_PRIVATE_KEY_FILE=/etc/blackchin-authority/signing-key.pem
AUTHORITY_DATABASE_CONFIG_FILE=/etc/blackchin-authority/database.json
AUTHORITY_SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
EOF
cat > /etc/blackchin/api-remote.env <<EOF
SIGNER_SOCKET_PATH=/run/blackchin-signer/sign.sock
SIGNER_TRANSPORT_TOKEN=$signer_token
AUTHORITY_SOCKET_PATH=/run/blackchin-authority/authority.sock
AUTHORITY_TRANSPORT_TOKEN=$authority_token
EOF
chown root:root /etc/blackchin/signer.env /etc/blackchin/authority.env
chmod 0644 /etc/blackchin/signer.env /etc/blackchin/authority.env
chown root:blackchin /etc/blackchin/api-remote.env
chmod 0640 /etc/blackchin/api-remote.env

unset signer_token authority_token authority_public_key
unset VAULT_TOKEN

echo "Signer and Authority runtime configuration created with separate OS ownership."
echo "A fresh Ed25519 Authority key and unique transport tokens were generated."
echo "API transport tokens are stored in /etc/blackchin/api-remote.env (root:blackchin, mode 0640)."
echo "No private key or transport token was printed; no service was started and API mode was not changed."
