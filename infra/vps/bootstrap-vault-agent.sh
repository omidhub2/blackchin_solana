#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash infra/vps/bootstrap-vault-agent.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
VAULT_ADDR="http://127.0.0.1:8200"
POLICY_FILE="$REPO_ROOT/infra/local/vault/policies/blackchin-signer.hcl"
CONFIG_DIR="/etc/blackchin-signer"
ROLE_ID_FILE="$CONFIG_DIR/vault-role-id"
SECRET_ID_FILE="$CONFIG_DIR/vault-secret-id"
AGENT_CONFIG="$CONFIG_DIR/vault-agent.hcl"
AGENT_UNIT="$SCRIPT_DIR/blackchin-vault-agent.service"
SINK_FILE="/run/blackchin-vault-agent/token"
TEMP_DIR=""

cleanup() {
  unset VAULT_TOKEN root_token role_id secret_id
  if [[ -n "$TEMP_DIR" && -d "$TEMP_DIR" ]]; then
    rm -rf -- "$TEMP_DIR"
  fi
}
trap cleanup EXIT

for tool in vault systemctl install runuser stat; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "Required tool is missing: $tool" >&2
    exit 1
  }
done

id blackchin-signer >/dev/null 2>&1 || {
  echo "Required OS account is missing: blackchin-signer" >&2
  exit 1
}
getent group blackchin-signer-rpc >/dev/null || {
  echo "Required OS group is missing: blackchin-signer-rpc" >&2
  exit 1
}
[[ -r "$POLICY_FILE" && -r "$AGENT_UNIT" ]] || {
  echo "Signer policy or Vault Agent unit template is missing from this checkout." >&2
  exit 1
}

export VAULT_ADDR
if ! vault status >/dev/null 2>&1; then
  echo "Vault is unreachable or sealed. Start and unseal it before continuing." >&2
  exit 1
fi

read -rsp "Vault bootstrap root token: " root_token
printf '\n'
export VAULT_TOKEN="$root_token"
unset root_token
vault token lookup >/dev/null

install -d -o vault -g vault -m 0750 /var/log/vault
if ! vault audit list -format=json | grep -q '"file/"'; then
  vault audit enable file file_path=/var/log/vault/audit.log
fi

if ! vault secrets list -format=json | grep -q '"transit/"'; then
  vault secrets enable transit
fi

if ! vault read transit/keys/blackchin-envelope >/dev/null 2>&1; then
  vault write -f transit/keys/blackchin-envelope \
    type=aes256-gcm96 \
    exportable=false \
    allow_plaintext_backup=false
fi

key_type="$(vault read -field=type transit/keys/blackchin-envelope)"
key_exportable="$(vault read -field=exportable transit/keys/blackchin-envelope)"
key_backup="$(vault read -field=allow_plaintext_backup transit/keys/blackchin-envelope)"
key_deletion="$(vault read -field=deletion_allowed transit/keys/blackchin-envelope)"
if [[ "$key_type" != "aes256-gcm96" || "$key_exportable" != "false" ||
      "$key_backup" != "false" || "$key_deletion" != "false" ]]; then
  echo "Transit key metadata does not match required non-exportable settings; inspect it manually." >&2
  exit 1
fi

vault policy write blackchin-signer "$POLICY_FILE"

if ! vault auth list -format=json | grep -q '"approle/"'; then
  vault auth enable approle
fi

vault write auth/approle/role/blackchin-signer \
  token_policies=blackchin-signer \
  token_no_default_policy=true \
  token_period=1h \
  secret_id_ttl=720h \
  secret_id_num_uses=0 \
  bind_secret_id=true >/dev/null

install -d -o blackchin-signer -g blackchin-signer-rpc -m 0700 "$CONFIG_DIR"

role_file_present=false
secret_file_present=false
[[ -e "$ROLE_ID_FILE" ]] && role_file_present=true
[[ -e "$SECRET_ID_FILE" ]] && secret_file_present=true

if [[ "$role_file_present" != "$secret_file_present" ]]; then
  echo "Only one AppRole credential file exists. Inspect it manually; no credential was replaced." >&2
  exit 1
fi

if [[ "$role_file_present" == "false" ]]; then
  role_id="$(vault read -field=role_id auth/approle/role/blackchin-signer/role-id)"
  secret_id="$(vault write -f -field=secret_id auth/approle/role/blackchin-signer/secret-id)"
  [[ -n "$role_id" && -n "$secret_id" ]] || {
    echo "Vault did not issue complete AppRole credentials." >&2
    exit 1
  }

  TEMP_DIR="$(mktemp -d "$CONFIG_DIR/.vault-agent-bootstrap.XXXXXX")"
  umask 077
  printf '%s' "$role_id" > "$TEMP_DIR/role-id"
  printf '%s' "$secret_id" > "$TEMP_DIR/secret-id"
  chown blackchin-signer:blackchin-signer-rpc "$TEMP_DIR/role-id" "$TEMP_DIR/secret-id"
  chmod 0600 "$TEMP_DIR/role-id" "$TEMP_DIR/secret-id"
  mv "$TEMP_DIR/role-id" "$ROLE_ID_FILE"
  mv "$TEMP_DIR/secret-id" "$SECRET_ID_FILE"
  rmdir "$TEMP_DIR"
  TEMP_DIR=""
  unset role_id secret_id
else
  [[ -f "$ROLE_ID_FILE" && -s "$ROLE_ID_FILE" && -f "$SECRET_ID_FILE" && -s "$SECRET_ID_FILE" ]] || {
    echo "Existing AppRole credential files are invalid or empty; inspect them manually." >&2
    exit 1
  }
  chown blackchin-signer:blackchin-signer-rpc "$ROLE_ID_FILE" "$SECRET_ID_FILE"
  chmod 0600 "$ROLE_ID_FILE" "$SECRET_ID_FILE"
fi

cat > "$AGENT_CONFIG" <<'HCL'
vault {
  address = "http://127.0.0.1:8200"
}

auto_auth {
  method "approle" {
    mount_path = "auth/approle"
    config = {
      role_id_file_path = "/etc/blackchin-signer/vault-role-id"
      secret_id_file_path = "/etc/blackchin-signer/vault-secret-id"
      remove_secret_id_file_after_reading = false
    }
  }

  sink "file" {
    config = {
      path = "/run/blackchin-vault-agent/token"
      mode = 0600
    }
  }
}
HCL
chown root:blackchin-signer-rpc "$AGENT_CONFIG"
chmod 0640 "$AGENT_CONFIG"

install -o root -g root -m 0644 "$AGENT_UNIT" /etc/systemd/system/blackchin-vault-agent.service
systemctl daemon-reload
systemctl enable blackchin-vault-agent.service
if systemctl is-active --quiet blackchin-vault-agent.service; then
  systemctl restart blackchin-vault-agent.service
else
  systemctl start blackchin-vault-agent.service
fi

for ((attempt = 0; attempt < 20; attempt += 1)); do
  [[ -s "$SINK_FILE" ]] && break
  sleep 1
done

if ! systemctl is-active --quiet blackchin-vault-agent.service ||
   [[ ! -f "$SINK_FILE" || ! -s "$SINK_FILE" ]]; then
  echo "Vault Agent did not become ready. Check systemctl status and journalctl for the Agent unit." >&2
  exit 1
fi

sink_owner="$(stat -c '%U:%G:%a' "$SINK_FILE")"
if [[ "$sink_owner" != "blackchin-signer:blackchin-signer-rpc:600" ]]; then
  echo "Vault Agent token sink has unexpected ownership or permissions: $sink_owner" >&2
  exit 1
fi

unset VAULT_TOKEN
echo "Transit key metadata verified; signer policy and AppRole configured."
echo "Keep the Vault bootstrap token secured until all Vault-side service setup is complete, then revoke it."
echo "Vault Agent is active and its token sink has restricted permissions."
echo "No root token, AppRole SecretID or sink token was printed."
