#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo 'Build as an unprivileged user on Linux.' >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
commit="${1:-$(git rev-parse HEAD)}"
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] || { echo 'An exact commit is required.' >&2; exit 1; }
work="$(mktemp -d /tmp/blackchin-final.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
git archive "$commit" | tar -xf - -C "$work"
export NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=1024
npm ci --ignore-scripts --prefix "$work"
for runtime in evm tron ton; do
  npm ci --ignore-scripts --prefix "$work/services/$runtime"
  npm test --prefix "$work/services/$runtime"
done
for app in wallet-web walwel; do
  npm ci --ignore-scripts --prefix "$work/apps/$app"
  BLACKCHIN_API_URL=http://127.0.0.1:3000 npm run build --prefix "$work/apps/$app"
done
cargo build --release --locked --manifest-path "$work/nitro/signer-server/Cargo.toml"
mkdir -p "$work/bin"
install -m 0755 "$work/nitro/signer-server/target/release/blackchin-signer-server" "$work/bin/blackchin-signer-server"
printf '%s\n' "$commit" > "$work/DEPLOYED_COMMIT"
mkdir -p dist
artifact="$PWD/dist/blackchin-final-$commit.tar.gz"
[[ ! -e "$artifact" ]] || { echo 'Existing release preserved.' >&2; exit 1; }
tar --exclude='*/.next/cache' --exclude='*/target' --exclude='*/test-artifacts' -czf "$artifact" -C "$work" .
sha256sum "$artifact"
echo 'Full source, runtimes, both UIs and signer built. No live service changed.'
