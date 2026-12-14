#!/usr/bin/env bash
# Routine update of an already unified host; no identity import or migration.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
[[ $# -eq 3 ]] || { echo 'Usage: update-unified-release.sh ARTIFACT COMMIT SHA256' >&2; exit 1; }
artifact=$(realpath -e -- "$1")
commit=$2
checksum=$3
[[ $commit =~ ^[a-f0-9]{40}$ && $checksum =~ ^[a-f0-9]{64}$ ]] || exit 1
printf '%s  %s\n' "$checksum" "$artifact" | sha256sum --check -
base=/opt/blackchin-production
release="$base/releases/$commit"
previous=$(readlink -e "$base/current")
[[ $previous == "$base/releases/"* && -f "$previous/DEPLOYED_COMMIT" ]] || exit 1
[[ -f /etc/blackchin-production/unified-review.env && -f /etc/blackchin-authority-review/review.env ]] || {
  echo 'Existing unified identity setup is required.' >&2; exit 1;
}
if [[ ! -e $release ]]; then
  install -d -m 0755 "$release"
  tar -xzf "$artifact" -C "$release" --no-same-owner --no-same-permissions
fi
[[ $(cat "$release/DEPLOYED_COMMIT") == "$commit" ]] || exit 1
test -f "$release/apps/wallet-web/.next/BUILD_ID"
test -f "$release/apps/wallet-web/app/icon.svg"
test -f "$release/src/core/withdrawals/authority-withdrawal-continuation.service.js"
chown -R root:root "$release"
chmod -R a+rX "$release"
install -d -o blackchin-web -g blackchin-web -m 0750 "$release/apps/wallet-web/.next/cache"
runuser -u blackchin -- test -r "$release/src/index.js"
runuser -u blackchin-web -- test -r "$release/apps/wallet-web/.next/BUILD_ID"
# Config and migration checks are read-only; this updater never reads migrator.env.
runuser -u blackchin -- /usr/bin/node \
  --env-file=/etc/blackchin-production/api.env \
  --env-file=/etc/blackchin-production/api-remote.env \
  --env-file=/etc/blackchin-production/unified-review.env \
  "$release/scripts/mainnet-preflight.mjs"
nginx -t
units=(blackchin-api blackchin-web blackchin-authority blackchin-dashboard-authority-review)
switch_release() {
  ln -s "$1" "$base/current.update.$$"
  mv -Tf "$base/current.update.$$" "$base/current"
}
rollback() {
  trap - ERR INT TERM
  echo 'Update failed; restoring previous code release. Identities and keys were not changed.' >&2
  systemctl stop "${units[@]}" || true
  switch_release "$previous"
  systemctl reset-failed "${units[@]}" || true
  systemctl start blackchin-dashboard-authority-review blackchin-authority || true
  systemctl start blackchin-api blackchin-web || true
  exit 1
}
trap rollback ERR INT TERM
systemctl stop "${units[@]}"
switch_release "$release"
systemctl reset-failed "${units[@]}"
systemctl start blackchin-dashboard-authority-review blackchin-authority
systemctl start blackchin-api blackchin-web
wait_http() {
  local url=$1 expected=$2 code
  for attempt in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url" || true)
    [[ $code == "$expected" ]] && return 0
    sleep 2
  done
  echo "Readiness failed: $url" >&2
  return 1
}
wait_http http://127.0.0.1:3000/health/ready 200
wait_http http://127.0.0.1:3001/login 200
wait_http https://91.239.211.189/login 200
wait_http https://91.239.211.189/icon.svg 200
runuser -u blackchin -- /usr/bin/node \
  --env-file=/etc/blackchin-production/api.env \
  --env-file=/etc/blackchin-production/api-remote.env \
  --env-file=/etc/blackchin-production/unified-review.env \
  "$release/scripts/mainnet-preflight.mjs" --readiness
trap - ERR INT TERM
cat "$release/DEPLOYED_COMMIT"
echo 'Update verified: automatic Authority continuation and browser icon are active.'
