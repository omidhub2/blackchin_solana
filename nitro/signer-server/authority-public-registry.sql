-- Apply to blackchin_signer_mainnet as its owner. Same OS peer identity as
-- Authority, with access to public identity/lifecycle columns ONLY.
GRANT CONNECT ON DATABASE blackchin_signer_mainnet TO "blackchin-authority";
GRANT USAGE ON SCHEMA public TO "blackchin-authority";
GRANT SELECT(tenant_id,wallet_id,account_index,public_key,active)
  ON signer_children TO "blackchin-authority";
GRANT SELECT(tenant_id,wallet_id,network,active)
  ON signer_roots TO "blackchin-authority";
