/**
 * HD wallet dependencies, resolvable from the environment.
 *
 * Everything the HD services need (pool, cipher, network, RPC functions) is
 * injected so unit tests can run without PostgreSQL or Solana RPC.
 */
import { createConfiguredRemoteSigning } from './security/configured-remote-signing.js';
import { PublicKey } from '@solana/web3.js';

import { connection, solanaNetwork, commitment as defaultCommitment } from '../../config/connection.js';
import { pool } from '../../PostgreSQL/walletStorage.js';
import * as solana from '../../Solana/solTransfer.js';
import { getDefaultCipher } from './security/hd-envelope.js';

/**
 * Solana RPC facade used by the HD services. Delegates to the existing
 * adapter implementation instead of duplicating chain logic.
 */
export const solanaRpc = Object.freeze({
  supportsPreparationBoundary: true,
  network: solanaNetwork,
  commitment: defaultCommitment,
  // Wallet existence and tenant ownership are checked by the balance service
  // against its tenant-scoped database before it calls this RPC-only adapter.
  // The legacy getSolBalance helper intentionally looks up the legacy wallets
  // table, which does not contain tenant HD children in wallet_accounts.
  getBalance: async (publicKey, requestedCommitment) => {
    const address = new PublicKey(publicKey);
    const commitmentLevel = requestedCommitment ?? defaultCommitment;
    const lamports = await connection.getBalance(address, commitmentLevel);
    return {
      publicKey: address.toBase58(),
      network: solanaNetwork,
      commitment: commitmentLevel,
      lamports: String(lamports),
      sol: solana.formatLamports(lamports)
    };
  },
  getSlot: (commitment) => connection.getSlot(commitment ?? defaultCommitment),
  estimateTransfer: (input) => solana.estimateSolTransfer(input),
  estimateSolSweep: (input) => solana.estimateSolSweep(input),
  getSignatureStatuses: (signatures) =>
    connection.getSignatureStatuses(signatures, { searchTransactionHistory: true }),
  getRecentSignatures: (address, { limit = 25, until, before } = {}) =>
    connection.getSignaturesForAddress(
      new PublicKey(address),
      {
        limit,
        ...(until ? { until } : {}),
        ...(before ? { before } : {})
      },
      defaultCommitment
    ),
  getParsedTransaction: (signature, commitment) => connection.getParsedTransaction(signature, {
    commitment: commitment ?? defaultCommitment,
    maxSupportedTransactionVersion: 0
  }),
  sendSolWithSigner: (input) => solana.sendSolWithSigner(input),
  formatLamports: solana.formatLamports,
  parseSolToLamports: solana.parseSolToLamports,
  extractIncomingTransfers: solana.extractIncomingTransfers
});

let cachedDefaults;

/**
 * Lazily built production dependencies (creates no connection until used).
 */
export function getDefaultDependencies() {
  if (!cachedDefaults) {
    cachedDefaults = Object.freeze({
      ...createConfiguredRemoteSigning(),
      db: pool,
      pool,
      cipher: getDefaultCipher(),
      rpc: solanaRpc,
      network: solanaNetwork,
      commitment: defaultCommitment,
      now: () => new Date()
    });
  }

  return cachedDefaults;
}

export function resolveDependencies(overrides = {}) {
  const deps = getDefaultDependencies();

  return {
    ...deps,
    ...overrides,
    rpc: overrides.rpc ?? deps.rpc
  };
}
