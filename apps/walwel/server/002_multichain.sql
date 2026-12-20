-- Additive Walwel-only upgrade. Existing Solana records and schema v1 are preserved.
ALTER TABLE walwel_roots DROP CONSTRAINT walwel_roots_core_hd_id_key;
ALTER TABLE walwel_roots ADD CONSTRAINT walwel_roots_network_core_key UNIQUE(network,core_hd_id);
ALTER TABLE walwel_accounts DROP CONSTRAINT walwel_accounts_public_key_key;
ALTER TABLE walwel_accounts ADD CONSTRAINT walwel_accounts_network_address_key UNIQUE(network,public_key);
ALTER TABLE walwel_accounts ADD COLUMN core_account_id text;
CREATE UNIQUE INDEX walwel_accounts_network_core_key ON walwel_accounts(network,core_account_id);
CREATE TABLE walwel_asset_preferences(
 user_id uuid NOT NULL REFERENCES walwel_users(id),network_id text NOT NULL,asset_id text NOT NULL,
 visible boolean NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,network_id,asset_id)
);
REVOKE ALL ON walwel_asset_preferences FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON walwel_asset_preferences TO walwel_runtime;
