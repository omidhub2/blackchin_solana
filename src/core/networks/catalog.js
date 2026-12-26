import { AppError } from '../errors.js';

function freeze(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return Object.freeze(value);
}

// Identifiers are persisted identities, not display names or RPC parameters.
// Adding a catalog entry NEVER installs an adapter, starts a worker or grants signing.
export const NETWORKS = freeze([
  { id: 'solana-mainnet', name: 'Solana', family: 'solana', environment: 'mainnet', symbol: 'SOL', decimals: 9, legacyNetwork: 'mainnet-beta', identity: { genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }, implementation: 'legacy-solana' },
  { id: 'solana-devnet', name: 'Solana Devnet', family: 'solana', environment: 'testnet', symbol: 'SOL', decimals: 9, legacyNetwork: 'devnet', identity: { genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }, implementation: 'legacy-solana' },
  { id: 'solana-testnet', name: 'Solana Testnet', family: 'solana', environment: 'testnet', symbol: 'SOL', decimals: 9, legacyNetwork: 'testnet', identity: null, implementation: 'legacy-solana' },
  { id: 'bsc-mainnet', name: 'BNB Smart Chain', family: 'evm', environment: 'mainnet', symbol: 'BNB', decimals: 18, identity: { chainId: '56' }, implementation: 'planned' },
  { id: 'polygon-mainnet', name: 'Polygon', family: 'evm', environment: 'mainnet', symbol: 'POL', decimals: 18, identity: { chainId: '137' }, implementation: 'planned' },
  { id: 'ethereum-mainnet', name: 'Ethereum', family: 'evm', environment: 'mainnet', symbol: 'ETH', decimals: 18, identity: { chainId: '1' }, implementation: 'planned' },
  { id: 'bitcoin-mainnet', name: 'Bitcoin', family: 'bitcoin', environment: 'mainnet', symbol: 'BTC', decimals: 8, identity: null, implementation: 'planned' },
  { id: 'dogecoin-mainnet', name: 'Dogecoin', family: 'dogecoin', environment: 'mainnet', symbol: 'DOGE', decimals: 8, identity: null, implementation: 'planned' },
  { id: 'tron-mainnet', name: 'TRON', family: 'tron', environment: 'mainnet', symbol: 'TRX', decimals: 6, identity: null, implementation: 'planned' },
  { id: 'ton-mainnet', name: 'TON', family: 'ton', environment: 'mainnet', symbol: 'GRAM', decimals: 9, identity: {chainId:'-239'}, implementation: 'planned' }
]);

export function networkById(id) {
  const network = typeof id === 'string' && NETWORKS.find(row => row.id === id);
  if (!network) throw new AppError('Unknown network identifier', 404, 'NETWORK_NOT_FOUND');
  return network;
}

export function legacySolanaId(network) {
  return NETWORKS.find(row => row.family === 'solana' && row.legacyNetwork === network)?.id ?? null;
}

export function networkCatalog(legacyNetwork) {
  const currentNetworkId = legacySolanaId(legacyNetwork);
  return { currentNetworkId, items: NETWORKS.map(network => {
    const runtimeAvailable = network.id === currentNetworkId;
    return { ...network, runtimeAvailable, status: runtimeAvailable ? 'configured' : 'not-available',
      capabilities: { balances: runtimeAvailable, receive: runtimeAvailable, createWallet: runtimeAvailable,
        deriveAccount: runtimeAvailable, submitTransfer: runtimeAvailable, tokens: false },
      // Capabilities describe implemented routes, not policy, MFA or RPC health.
      nativeAssetId: `${network.id}:native` };
  }) };
}

export function assertLegacyNetworkSelection(requestedId, legacyNetwork) {
  if (requestedId === undefined) return; // Original API clients keep their exact runtime.
  networkById(requestedId);
  if (requestedId !== legacySolanaId(legacyNetwork)) {
    throw new AppError('This network has no active execution runtime', 409, 'NETWORK_EXECUTION_UNAVAILABLE');
  }
}

// Keys are unambiguous even when tenants, addresses or request IDs contain separators.
export function networkOperationKey(networkId, tenantId, kind, reference) {
  networkById(networkId);
  if (![tenantId, kind, reference].every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) {
    throw new TypeError('Explicit tenant, operation and reference are required');
  }
  return JSON.stringify([networkId, tenantId, kind, reference]);
}
