-- Additive planning storage only. No Solana table, key, policy, balance or worker is changed.
-- Applying this migration does not enable any network or change the legacy runtime.
CREATE TABLE network_profile_drafts (
  network_id TEXT PRIMARY KEY CHECK(network_id IN (
    'solana-mainnet','solana-devnet','solana-testnet','bsc-mainnet','bsc-testnet',
    'ethereum-mainnet','bitcoin-mainnet','dogecoin-mainnet','tron-mainnet')),
  version BIGINT NOT NULL CHECK(version>0 AND version<=9007199254740991),
  profile JSONB NOT NULL CHECK(jsonb_typeof(profile)='object'),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE network_profile_audit (
  id BIGSERIAL PRIMARY KEY,
  network_id TEXT NOT NULL REFERENCES network_profile_drafts(network_id),
  version BIGINT NOT NULL,
  profile JSONB NOT NULL CHECK(jsonb_typeof(profile)='object'),
  actor_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(network_id,version)
);
REVOKE ALL ON network_profile_drafts,network_profile_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE network_profile_audit_id_seq FROM PUBLIC;
DO $block$
BEGIN
  -- Existing control-plane identity only. Tenant/deposit roles receive no grants.
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='blackchin_mainnet_control') THEN
    GRANT SELECT,INSERT,UPDATE ON network_profile_drafts TO blackchin_mainnet_control;
    GRANT SELECT,INSERT ON network_profile_audit TO blackchin_mainnet_control;
    GRANT USAGE,SELECT ON SEQUENCE network_profile_audit_id_seq TO blackchin_mainnet_control;
  END IF;
END;
$block$;
