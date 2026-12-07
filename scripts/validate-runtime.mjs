import { existsSync } from 'node:fs';
import { assertMainnetRuntime } from '../src/infrastructure/security/custody-network.js';
try {
  // A production release must be self-contained with externally supplied env;
  // modules must never fill missing variables from an old checkout's .env.
  if (process.env.NODE_ENV !== 'production' || existsSync(new URL('../.env', import.meta.url))) throw new Error();
  if (!['devnet', 'mainnet-beta'].includes(process.env.SOLANA_NETWORK) || process.env.WALLET_SIGNING_MODE !== 'remote') throw new Error();
  assertMainnetRuntime();
  console.info('Production runtime configuration accepted.');
} catch {
  console.error('Production configuration rejected. Use explicit external env files, remote signing and no checkout .env.');
  process.exitCode = 1;
}
