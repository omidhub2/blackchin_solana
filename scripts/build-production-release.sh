#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux ]] || { echo 'Build production artifacts on Linux.' >&2; exit 1; }
[[ $EUID -ne 0 ]] || { echo 'Build as an unprivileged user.' >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Commit reviewed changes before building.' >&2; exit 1; }
COMMIT="$(git rev-parse HEAD)"
BUILD_DIR="$(mktemp -d /tmp/blackchin-release.XXXXXXXX)"
trap 'rm -rf -- "$BUILD_DIR"' EXIT
git archive "$COMMIT" | tar -xf - -C "$BUILD_DIR"
[[ ! -e "$BUILD_DIR/.env" && ! -e "$BUILD_DIR/apps/wallet-web/.env.local" ]] || { echo 'Tracked runtime secrets are forbidden.' >&2; exit 1; }
(
  cd "$BUILD_DIR"
  npm ci
  # Independent package/lockfile: private EVM review imports never change Solana dependencies.
  if [[ -f services/evm/package-lock.json ]]; then
    npm ci --ignore-scripts --prefix services/evm
    npm test --prefix services/evm
    npm prune --omit=dev --ignore-scripts --prefix services/evm
  fi
  npm ci --prefix apps/wallet-web
  npm run typecheck --prefix apps/wallet-web
  # Only the local backend address is embedded. No deployment secrets at build.
  env -i PATH="$PATH" BLACKCHIN_API_URL=http://127.0.0.1:3000 NEXT_TELEMETRY_DISABLED=1 npm run build --prefix apps/wallet-web
  printf '%s\n' "$COMMIT" > DEPLOYED_COMMIT
)
mkdir -p "$REPO_ROOT/dist"
ARTIFACT="$REPO_ROOT/dist/blackchin-$COMMIT.tar.gz"
[[ ! -e "$ARTIFACT" ]] || { echo 'Release artifact already exists; preserve it.' >&2; exit 1; }
tar --exclude='./apps/wallet-web/.next/cache' -czf "$ARTIFACT" -C "$BUILD_DIR" .
sha256sum "$ARTIFACT"
