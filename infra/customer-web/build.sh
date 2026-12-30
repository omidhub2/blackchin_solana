#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ ! -d node_modules ]; then
 core_runtime=$(systemctl show blackchin-api -p WorkingDirectory --value)
 ln -s "$core_runtime/node_modules" node_modules
fi
export NEXT_TELEMETRY_DISABLED=1
export NODE_OPTIONS=--max-old-space-size=512
export NEXT_PUBLIC_EXCHANGE_URL=/exchange
export NEXT_PUBLIC_WALWEL_URL=/
export NEXT_PUBLIC_WALWEL_APP_URL=/exchange
export EXCHANGE_API_URL=http://127.0.0.1:3152
cd apps/site-web
npm ci --no-audit --no-fund
FRONT_BASE_PATH=/site npm run build
cp -a public .next/standalone/
mkdir -p .next/standalone/.next
cp -a .next/static .next/standalone/.next/
cd ../exchange-web
npm ci --no-audit --no-fund
EXCHANGE_BASE_PATH=/exchange npm run build
printf 'Customer site and Exchange builds completed. No services or keys changed.\n'
