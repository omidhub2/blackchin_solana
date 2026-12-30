#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
release=$PWD
cleanup(){ kill "${site_pid:-}" "${exchange_pid:-}" 2>/dev/null || true; }
trap cleanup EXIT
cd apps/site-web/.next/standalone
PORT=3201 HOSTNAME=127.0.0.1 NODE_ENV=production node server.js > "$release/site-probe.log" 2>&1 &
site_pid=$!
cd "$release/apps/exchange-web"
EXCHANGE_BASE_PATH=/exchange NODE_ENV=production node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3111 > "$release/exchange-probe.log" 2>&1 &
exchange_pid=$!
for i in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:3201/site > /dev/null && curl -fsS http://127.0.0.1:3111/exchange > /dev/null; then break; fi
    sleep 1
done
curl -fsS http://127.0.0.1:3201/site > "$release/site-probe.html"
curl -fsS http://127.0.0.1:3111/exchange > "$release/exchange-probe.html"
grep -q 'walwelAuthDialog' "$release/site-probe.html"
grep -q '/site/_next/' "$release/site-probe.html"
grep -q '/exchange/_next/' "$release/exchange-probe.html"
curl -fsS http://127.0.0.1:3201/site/assets/f2271accb667737b.svg > /dev/null
if [ "${1:-}" != "--web-only" ]; then
curl -fsS http://127.0.0.1:3152/api/exchange/auth/session | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("user") is None; print("Independent Exchange account API reachable; signupEnabled="+str(d.get("signupEnabled")))'
fi
printf 'Linux staging verified: site, Exchange, bundled static paths and logo. No live account or payment created.\n'

