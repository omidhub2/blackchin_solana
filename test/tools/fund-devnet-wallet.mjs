/** Explicit test-only funding from an operator-selected existing Devnet wallet. */
import { PublicKey } from '@solana/web3.js';
import { createCipher, createEnvKeyProvider } from '../../src/infrastructure/security/hd-envelope.js';
import { decryptLegacyPrivateKey } from '../../src/infrastructure/security/legacy-wallet.js';
import { zeroizeKeypair } from '../../src/infrastructure/security/wallet-signer.js';
import { sendSolWithSigner } from '../../Solana/solTransfer.js';

export function transferRpc(rpc) {
  return {
    getLatestBlockhash: (commitment) => rpc.getLatestBlockhash(commitment),
    getFeeForMessage: async (message, commitment) => (await rpc.getFeeForMessage(message, commitment)).value,
    getBalance: (key, commitment) => rpc.getBalance(key, commitment),
    sendRawTransaction: (raw, options) => rpc.sendRawTransaction(raw, options),
    getBlockHeight: (commitment) => rpc.getBlockHeight(commitment),
    confirmTransaction: (strategy, commitment) => rpc.confirmTransaction(strategy, commitment)
  };
}

export async function fundDisposableDevnetWallet({ rpc, recipient }) {
  if (process.env.RUN_SIGNER_DEVNET !== '1' || !process.env.DEVNET_FUNDING_WALLET) {
    throw new Error('Explicit live Devnet funding configuration is required');
  }
  if (await rpc.getGenesisHash() !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error('Funding requires the verified Devnet cluster');
  }
  const source = new PublicKey(process.env.DEVNET_FUNDING_WALLET).toBase58();
  const destination = new PublicKey(recipient).toBase58();
  if (source === destination) throw new Error('Funding destination must be disposable');
  const { pool } = await import('../../PostgreSQL/walletStorage.js');
  let keypair;
  let provider;
  let persisted;
  try {
    const client = await pool.connect();
    let row;
    try {
      await client.query('BEGIN READ ONLY');
      const found = await client.query(`SELECT public_key,private_key_encrypted,private_key_iv,private_key_auth_tag
        FROM wallets WHERE public_key=$1`, [source]);
      if (found.rowCount !== 1) throw new Error('Funding wallet must match exactly one stored record');
      row = found.rows[0];
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    provider = createEnvKeyProvider({ ENCRYPTION_KEY: process.env.ENCRYPTION_KEY });
    const cipher = createCipher(provider);
    keypair = decryptLegacyPrivateKey({ publicKey: source, privateKey: cipher.decrypt(
      row.private_key_encrypted, row.private_key_iv, row.private_key_auth_tag, { keyVersion: 1 }) });
    const result = await sendSolWithSigner({
      fromPublicKey: source, toPublicKey: destination, amountSol: '0.002', commitment: 'confirmed',
      getKeypair: () => keypair, rpcConnection: transferRpc(rpc),
      onSigned: async ({ signature }) => {
        persisted = signature;
        console.log(JSON.stringify({ devnetFundingSigned: signature, from: source, to: destination, amountLamports: '2000000' }));
      }
    });
    return result.signature;
  } catch {
    if (persisted) console.log(JSON.stringify({ devnetFundingNeedsReconciliation: persisted }));
    throw new Error('Explicit Devnet wallet funding failed');
  } finally {
    zeroizeKeypair(keypair);
    provider?.keyFor(1).fill(0);
    await pool.end();
  }
}
