-- Extend optional profile planning storage only; Polygon execution uses isolated databases.
-- Keep existing draft identities and audit references intact. No network is activated here.
ALTER TABLE network_profile_drafts DROP CONSTRAINT network_profile_drafts_network_id_check;
ALTER TABLE network_profile_drafts ADD CONSTRAINT network_profile_drafts_network_id_check
  CHECK(network_id IN (
    'solana-mainnet','solana-devnet','solana-testnet','bsc-mainnet','bsc-testnet',
    'ethereum-mainnet','bitcoin-mainnet','dogecoin-mainnet','tron-mainnet','polygon-mainnet'));
