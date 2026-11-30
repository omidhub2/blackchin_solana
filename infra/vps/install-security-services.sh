#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash infra/vps/install-security-services.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
TARGET="/opt/blackchin"
BUILD_BIN="$REPO_ROOT/nitro/signer-server/target/release/blackchin-signer-server"
STAGE=""
cleanup() {
  if [[ -n "$STAGE" && -d "$STAGE" ]]; then rm -rf -- "$STAGE"; fi
}
trap cleanup EXIT

for tool in git npm install cp chown chmod systemctl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required tool is missing: $tool" >&2; exit 1; }
done
[[ -x /usr/bin/node ]] || { echo "Node.js is missing at /usr/bin/node." >&2; exit 1; }
[[ -x "$BUILD_BIN" ]] || {
  echo "Release signer binary is missing. Build it first with Cargo --locked." >&2
  exit 1
}
for path in scripts/authority-server.mjs src package.json package-lock.json infra/vps/blackchin-signer.service infra/vps/blackchin-authority.service; do
  [[ -e "$REPO_ROOT/$path" ]] || { echo "Required repository file is missing: $path" >&2; exit 1; }
done

if [[ -e "$TARGET" ]]; then
  echo "$TARGET already exists. Review it manually; this installer will not overwrite it." >&2
  exit 1
fi

commit="$(git -C "$REPO_ROOT" rev-parse --verify HEAD)"
STAGE="$(mktemp -d /opt/.blackchin-install.XXXXXX)"
install -d -o root -g root -m 0755 "$STAGE/app" "$STAGE/bin"
cp -a "$REPO_ROOT/scripts" "$STAGE/app/"
cp -a "$REPO_ROOT/src" "$STAGE/app/"
cp -a "$REPO_ROOT/package.json" "$REPO_ROOT/package-lock.json" "$STAGE/app/"
(
  cd "$STAGE/app"
  npm ci --omit=dev --no-audit --no-fund
)
install -o root -g root -m 0755 "$BUILD_BIN" "$STAGE/bin/blackchin-signer-server"
printf '%s\n' "$commit" > "$STAGE/DEPLOYED_COMMIT"
chown -R root:root "$STAGE"
chmod -R go-w "$STAGE"
chmod 0755 "$STAGE"

mv -- "$STAGE" "$TARGET"
STAGE=""
install -o root -g root -m 0644 "$SCRIPT_DIR/blackchin-signer.service" /etc/systemd/system/blackchin-signer.service
install -o root -g root -m 0644 "$SCRIPT_DIR/blackchin-authority.service" /etc/systemd/system/blackchin-authority.service
systemctl daemon-reload

echo "Installed root-owned application and signer binary at $TARGET."
echo "Installed signer and authority unit files; neither service was enabled or started."
echo "Deployment commit: $(cat "$TARGET/DEPLOYED_COMMIT")"
echo "No environment files, transport tokens, database credentials, or Authority keys were installed."
