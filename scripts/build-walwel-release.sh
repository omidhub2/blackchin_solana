#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo 'Build on Linux as an unprivileged user.' >&2; exit 1; }
repo="$(git rev-parse --show-toplevel)"
cd "$repo"
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Commit changes before building.' >&2; exit 1; }
commit="$(git rev-parse HEAD)"
build="$(mktemp -d /tmp/walwel-build.XXXXXXXX)"
trap 'rm -rf -- "$build"' EXIT
git archive "$commit" | tar -xf - -C "$build"
(
  cd "$build"
  npm ci --ignore-scripts
  npm ci --ignore-scripts --prefix apps/walwel
  npm run typecheck --prefix apps/walwel
  NEXT_TELEMETRY_DISABLED=1 npm run build --prefix apps/walwel
  # Include the corporate frontend so the core bridge can be deployed from
  # this reviewed artifact without removing its existing operator dashboard.
  npm ci --ignore-scripts --prefix apps/wallet-web
  npm run typecheck --prefix apps/wallet-web
  NEXT_TELEMETRY_DISABLED=1 BLACKCHIN_API_URL=http://127.0.0.1:3000 npm run build --prefix apps/wallet-web
  printf '%s\n' "$commit" > DEPLOYED_COMMIT
)
mkdir -p "$repo/dist"
artifact="$repo/dist/walwel-$commit.tar.gz"
[[ ! -e "$artifact" ]] || { echo 'Artifact already exists; preserve the verified build.' >&2; exit 1; }
tar --exclude='*/.next/cache' --exclude='*/test-artifacts' -czf "$artifact" -C "$build" .
sha256sum "$artifact"
