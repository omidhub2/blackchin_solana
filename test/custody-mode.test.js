import test from 'node:test';
import assert from 'node:assert/strict';
import { assertLocalCustodyAllowed } from '../src/infrastructure/security/custody-mode.js';
import { createConfiguredRemoteSigning } from '../src/infrastructure/security/configured-remote-signing.js';
// Import checks must never use live database credentials.
process.env.DATABASE_URL = 'postgresql://fixture:fixture@127.0.0.1:1/fixture?sslmode=verify-full';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.SOLANA_NETWORK = 'devnet';
const {createAndSaveWallet} = await import('../PostgreSQL/createWallet.js');
const {loadWallet, loadWalletByPublicKey, saveWallet} = await import('../PostgreSQL/walletStorage.js');

test('remote signing configuration fails closed on missing settings and invalid modes', () => {
  assert.deepEqual(createConfiguredRemoteSigning({ WALLET_SIGNING_MODE: 'legacy' }), {});
  assert.throws(() => createConfiguredRemoteSigning({ WALLET_SIGNING_MODE: 'invalid' }));
  assert.throws(() => createConfiguredRemoteSigning({ WALLET_SIGNING_MODE: 'remote' }));
  const configured = createConfiguredRemoteSigning({ WALLET_SIGNING_MODE: 'remote',
    SIGNER_SOCKET_PATH: '/tmp/test-signer.sock', SIGNER_TRANSPORT_TOKEN: 's'.repeat(64),
    AUTHORITY_SOCKET_PATH: '/tmp/test-authority.sock', AUTHORITY_TRANSPORT_TOKEN: 'a'.repeat(64) });
  assert.equal(typeof configured.remoteWalletSigner.forWallet, 'function');
  assert.equal(typeof configured.remoteWalletCustody.execute, 'function');
});

test('remote mode blocks standalone creation and legacy secret access before database work', async () => {
  const previous = process.env.WALLET_SIGNING_MODE;
  process.env.WALLET_SIGNING_MODE = 'remote';
  try {
    assert.throws(assertLocalCustodyAllowed, (error) => error.code === 'LOCAL_KEY_CUSTODY_DISABLED');
    for (const operation of [() => createAndSaveWallet(), () => loadWallet(),
      () => loadWalletByPublicKey('11111111111111111111111111111111'), () => saveWallet({})]) {
      await assert.rejects(operation, (error) => error.code === 'LOCAL_KEY_CUSTODY_DISABLED');
    }
  } finally {
    if (previous === undefined) delete process.env.WALLET_SIGNING_MODE;
    else process.env.WALLET_SIGNING_MODE = previous;
  }
});
