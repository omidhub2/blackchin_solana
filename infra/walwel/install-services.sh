#!/usr/bin/env bash
# Installs ONLY Walwel services. Core/Authority bridge activation is a separate,
# reviewed deployment; this script never restarts corporate services.
set -euo pipefail
[[ $EUID -eq 0 && $# -eq 2 ]] || { echo 'Usage: sudo bash infra/walwel/install-services.sh ARTIFACT SHA256' >&2; exit 1; }
artifact="$(realpath -- "$1")"
expected="$2"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid SHA-256.' >&2; exit 1; }
printf '%s  %s\n' "$expected" "$artifact" | sha256sum --check -
[[ -f /etc/walwel/api.env ]] || { echo 'Configure /etc/walwel/api.env first; see docs/walwel.md. No services changed.' >&2; exit 1; }
[[ "$(stat -c '%U:%a' /etc/walwel/api.env)" == root:600 ]] || { echo 'api.env must be root-owned mode 0600.' >&2; exit 1; }
commit="$(tar -xOf "$artifact" ./DEPLOYED_COMMIT)"
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid artifact commit.' >&2; exit 1; }
base=/opt/walwel
release="$base/releases/$commit"
previous="$(readlink -f "$base/current" 2>/dev/null || true)"
nginx_config=/etc/nginx/sites-available/walwel
nginx_backup="$nginx_config.before-$commit"
nginx_touched=false
had_enabled=false
[[ ! -e /etc/nginx/sites-enabled/walwel ]] || had_enabled=true
was_running=false
if systemctl is-active --quiet walwel-api && systemctl is-active --quiet walwel-web; then was_running=true; fi
wait_http(){
  local url=$1 code deadline=$((SECONDS+60))
  while (( SECONDS < deadline )); do
    code=$(curl --connect-timeout 2 --max-time 4 -s -o /dev/null -w '%{http_code}' "$url" || true)
    [[ "$code" == 200 ]] && return 0
    sleep 1
  done
  echo "Readiness timed out: $url (last HTTP ${code:-000})" >&2
  return 1
}
for identity in walwel-api walwel-web; do
  id "$identity" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$identity"
done
install -d -m 0755 "$base/releases"
if [[ ! -e "$release" ]]; then
  install -d -m 0755 "$release"
  tar -xzf "$artifact" -C "$release"
  chown -R root:root "$release"
  chmod -R a+rX "$release"
fi
[[ "$(cat "$release/DEPLOYED_COMMIT")" == "$commit" ]] || { echo 'Release identity mismatch.' >&2; exit 1; }
install -d -o walwel-web -g walwel-web -m 0750 "$release/apps/walwel/.next/cache"
install -m 0644 "$release/infra/walwel/walwel-api.service" /etc/systemd/system/walwel-api.service
install -m 0644 "$release/infra/walwel/walwel-web.service" /etc/systemd/system/walwel-web.service
ln -s "$release" "$base/current.next.$$"
mv -Tf "$base/current.next.$$" "$base/current"
systemctl daemon-reload
rollback(){
  trap - ERR
  if [[ "$nginx_touched" == true ]]; then
    if [[ -f "$nginx_backup" ]]; then cp -a "$nginx_backup" "$nginx_config";
    elif [[ "$had_enabled" == false && -L /etc/nginx/sites-enabled/walwel ]]; then rm -- /etc/nginx/sites-enabled/walwel; fi
    if nginx -t; then systemctl reload nginx || true; fi
  fi
  if [[ -n "$previous" && -d "$previous" ]]; then
    ln -s "$previous" "$base/current.rollback.$$"
    mv -Tf "$base/current.rollback.$$" "$base/current"
    if [[ "$was_running" == true ]]; then systemctl restart walwel-api walwel-web || true;
    else systemctl stop walwel-api walwel-web || true; fi
  else
    systemctl stop walwel-api walwel-web || true
  fi
  echo 'Walwel activation failed. Corporate services were not changed.' >&2
  exit 1
}
trap rollback ERR
systemctl restart walwel-api walwel-web
wait_http http://127.0.0.1:3102/api/walwel/health
wait_http http://127.0.0.1:3103/
test -r /etc/letsencrypt/live/91.239.211.189/fullchain.pem
[[ ! -e "$nginx_config" ]] || cp -a "$nginx_config" "$nginx_backup"
nginx_touched=true
install -m 0644 "$release/infra/walwel/nginx.conf" "$nginx_config"
[[ -e /etc/nginx/sites-enabled/walwel ]] || ln -s "$nginx_config" /etc/nginx/sites-enabled/walwel
nginx -t
systemctl reload nginx
# nginx reload schedules a new worker; successful systemctl reload does not
# mean a newly added listen socket is already accepting connections.
wait_http https://91.239.211.189:9443/
wait_http https://91.239.211.189:9443/api/walwel/health
systemctl enable walwel-api walwel-web
echo 'Walwel web and account API are active. Wallet execution follows the configured activation flag.'
