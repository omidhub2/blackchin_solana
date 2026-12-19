#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo 'Build as an unprivileged user on Linux.' >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Commit reviewed changes first.' >&2; exit 1; }
commit="$(git rev-parse HEAD)"
work="$(mktemp -d /tmp/blackchin-tron-build.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
git archive "$commit" services/tron src/core src/infrastructure src/api scripts infra package.json package-lock.json | tar -xf - -C "$work"
npm ci --ignore-scripts --prefix "$work/services/tron"
npm audit --omit=dev --prefix "$work/services/tron"
npm test --prefix "$work/services/tron"
npm prune --omit=dev --ignore-scripts --prefix "$work/services/tron"
printf '%s\n' "$commit" > "$work/DEPLOYED_COMMIT"
mkdir -p dist
artifact="$PWD/dist/blackchin-tron-$commit.tar.gz"
[[ ! -e "$artifact" ]] || { echo 'Existing artifact preserved.' >&2; exit 1; }
tar -czf "$artifact" -C "$work" .
sha256sum "$artifact"
