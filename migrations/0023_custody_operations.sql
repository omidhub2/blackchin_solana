-- Cross-service work is durable before calling Authority/Signer. No SQL locks
-- are held while waiting for external services.
CREATE TABLE custody_operations (
  id bigserial PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES tenants(id),
  hd_wallet_id bigint NOT NULL REFERENCES hd_wallets(id),
  target text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('lifecycle','accounts')),
  request jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_custody_pending_target ON custody_operations(tenant_id,hd_wallet_id,target) WHERE status='pending';
REVOKE ALL ON custody_operations FROM PUBLIC;
ALTER TABLE custody_operations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_access ON custody_operations TO blackchin_tenant_runtime
USING (tenant_id=private.current_tenant_id()) WITH CHECK (tenant_id=private.current_tenant_id());
CREATE POLICY tenant_isolation ON custody_operations AS RESTRICTIVE TO blackchin_tenant_runtime
USING (tenant_id=private.current_tenant_id()) WITH CHECK (tenant_id=private.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON custody_operations TO blackchin_tenant_runtime;
GRANT USAGE,SELECT ON SEQUENCE custody_operations_id_seq TO blackchin_tenant_runtime;
