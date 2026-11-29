import test from 'node:test';
import assert from 'node:assert/strict';
import { fundDisposableDevnetWallet } from './tools/fund-devnet-wallet.mjs';

test('existing-wallet test funding requires explicit configuration and verified Devnet', async () => {
  const previous = Object.fromEntries(['RUN_SIGNER_DEVNET','DEVNET_FUNDING_WALLET','DATABASE_URL'].map((name) => [name, process.env[name]]));
  process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';
  try {
    delete process.env.RUN_SIGNER_DEVNET;
    delete process.env.DEVNET_FUNDING_WALLET;
    await assert.rejects(() => fundDisposableDevnetWallet({ rpc: {}, recipient: '' }), /Explicit live Devnet/);
    process.env.RUN_SIGNER_DEVNET = '1';
    process.env.DEVNET_FUNDING_WALLET = '11111111111111111111111111111111';
    await assert.rejects(() => fundDisposableDevnetWallet({ rpc: { async getGenesisHash() { return 'wrong-cluster'; } }, recipient: '' }), /verified Devnet cluster/);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
