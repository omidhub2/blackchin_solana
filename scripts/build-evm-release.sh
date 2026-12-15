#!/usr/bin/env bash
set -euo pipefail
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo 'Build as an unprivileged user on Linux.' >&2; exit 1; }
root="$(git rev-parse --show-toplevel)"
cd "$root"
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Commit reviewed changes first.' >&2; exit 1; }
commit="$(git rev-parse HEAD)"
work="$(mktemp -d /tmp/blackchin-evm-build.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
git archive "$commit" services/evm src/core/networks src/infrastructure/security src/infrastructure/webhooks infra/evm | tar -xf - -C "$work"
(
  cd "$work"
  npm ci --ignore-scripts --prefix services/evm
  npm test --prefix services/evm
  npm prune --omit=dev --ignore-scripts --prefix services/evm
  printf '%s\n' "$commit" > DEPLOYED_COMMIT
)
chmod 0755 "$work"
mkdir -p dist
artifact="$root/dist/blackchin-evm-$commit.tar.gz"
[[ ! -e "$artifact" ]] || { echo 'Artifact already exists.' >&2; exit 1; }
tar -czf "$artifact" -C "$work" .
sha256sum "$artifact"
