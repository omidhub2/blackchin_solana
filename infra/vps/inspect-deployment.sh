#!/usr/bin/env bash
# Read-only host evidence. Never print Environment, process arguments, unit
# contents, nginx full config, connection strings or credential file contents.
set -euo pipefail
printf 'Host clock: '; date -u +'%Y-%m-%dT%H:%M:%SZ'
printf 'Node: '; node --version
printf 'Commit: '; git rev-parse HEAD
git status --short --branch
for unit in blackchin-api blackchin-web blackchin-signer blackchin-authority blackchin-vault-agent vault; do
  systemctl show "$unit.service" --property=Id,ActiveState,SubState,User,Group,WorkingDirectory --no-pager || true
done
tmux list-panes -a -F 'session=#{session_name} command=#{pane_current_command} path=#{pane_current_path}' 2>/dev/null || true
ss -lnt | awk 'NR==1 || /:(80|443|3000|3001|5432|8200)[[:space:]]/'
if command -v timedatectl >/dev/null; then timedatectl show --property=NTPSynchronized; fi
if command -v nginx >/dev/null; then
  # Only hostnames, never the entire nginx configuration.
  sudo nginx -T 2>/dev/null | awk '$1=="server_name" { print }' || true
fi
for file in /etc/blackchin/api-remote.env /etc/blackchin-production/api.env /etc/blackchin-production/api-remote.env; do
  if [[ -e "$file" ]]; then stat -c '%U:%G %a %n' "$file"; fi
done
