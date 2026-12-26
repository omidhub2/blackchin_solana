#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo 'Build as an unprivileged user on Linux.' >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
commit="${1:-$(git rev-parse HEAD)}"
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] || { echo 'Exact commit required.' >&2; exit 1; }
git cat-file -e "$commit^{commit}"
work="$(mktemp -d /tmp/blackchin-ton-build.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
git archive "$commit" services/ton services/tron/security.mjs src scripts infra apps/wallet-web apps/walwel package.json package-lock.json | tar -xf - -C "$work"
export NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=1024
npm ci --ignore-scripts --prefix "$work"
npm ci --ignore-scripts --prefix "$work/services/ton"
npm test --prefix "$work/services/ton"
npm audit --omit=dev --prefix "$work/services/ton"
for app in wallet-web walwel; do
  npm ci --ignore-scripts --prefix "$work/apps/$app"
  npm run build --prefix "$work/apps/$app"
done
printf '%s\n' "$commit" > "$work/DEPLOYED_COMMIT"
python3 - "$work" <<'PY'
import hashlib,json,subprocess,sys
from pathlib import Path
files={'blackchin-api':['src/api/server.js','src/api/routes/dashboard.routes.js','src/api/routes/evm.routes.js'],
       'blackchin-dashboard-authority-review':['scripts/dashboard-authority-review-server.mjs'],
       'walwel-api':['apps/walwel/server/multichain.mjs','apps/walwel/shared/networks.mjs','src/infrastructure/security/walwel-transfer-proof.js']}
baseline={unit:{name:hashlib.sha256(subprocess.check_output(['git','show','1b8072d:'+name])).hexdigest() for name in paths} for unit,paths in files.items()}
(Path(sys.argv[1])/'TON_BASELINES.json').write_text(json.dumps(baseline)+'\n')
PY
mkdir -p dist
artifact="$PWD/dist/blackchin-ton-$commit.tar.gz"
[[ ! -e "$artifact" ]] || { echo 'Existing TON artifact preserved.' >&2; exit 1; }
tar --exclude='*/.next/cache' --exclude='*/test-artifacts' -czf "$artifact" -C "$work" .
sha256sum "$artifact"
echo 'TON runtime and both frontends built. No live service changed.'
