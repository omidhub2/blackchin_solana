#!/usr/bin/env bash
# Frontend-only build: deployment reuses existing verified backend/dependencies.
set -euo pipefail
[[ $(uname -s) == Linux && $EUID -ne 0 ]] || exit 1
cd "$(git rev-parse --show-toplevel)"
[[ -z $(git status --porcelain --untracked-files=normal) ]] || { echo 'Commit changes before building.' >&2; exit 1; }
available=$(df -Pk /tmp | awk 'NR==2 {print $4}')
(( available >= 786432 )) || { echo 'At least 768 MiB available build space is required.' >&2; exit 1; }
commit=$(git rev-parse HEAD)
target="$PWD/dist/walwel-web-$commit.tar.gz"
[[ ! -e $target ]] || { echo 'Preserve the existing artifact.' >&2; exit 1; }
build=$(mktemp -d /tmp/walwel-web.XXXXXXXX)
trap 'rm -rf -- "$build"' EXIT
git archive "$commit" | tar -xf - -C "$build"
(
  cd "$build"
  npm ci --ignore-scripts --prefix apps/walwel
  npm run typecheck --prefix apps/walwel
  env -i PATH="$PATH" NEXT_TELEMETRY_DISABLED=1 npm run build --prefix apps/walwel
  printf '%s\n' "$commit" > DEPLOYED_COMMIT
)
mkdir -p dist
tar --exclude='*/node_modules' --exclude='*/.next/cache' --exclude='*/test-artifacts' -czf "$target" -C "$build" .
sha256sum "$target"
