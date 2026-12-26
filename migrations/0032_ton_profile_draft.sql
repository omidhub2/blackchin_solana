-- Add TON to optional planning storage. Execution/custody stay in isolated
-- databases. Preserve every existing profile and its immutable audit history.
ALTER TABLE network_profile_drafts DROP CONSTRAINT network_profile_drafts_network_id_check;
ALTER TABLE network_profile_drafts ADD CONSTRAINT network_profile_drafts_network_id_check
  CHECK(network_id IN (
    'solana-mainnet','solana-devnet','solana-testnet','bsc-mainnet','bsc-testnet',
    'ethereum-mainnet','bitcoin-mainnet','dogecoin-mainnet','tron-mainnet','polygon-mainnet','ton-mainnet'));
