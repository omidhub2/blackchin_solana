BEGIN;
CREATE TABLE ton_authority_instance (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  chain_id text NOT NULL CHECK(chain_id='-239')
);
CREATE TABLE ton_authority_requests (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  context jsonb NOT NULL,
  context_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
  expires_at timestamptz NOT NULL,
  reviewer text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id)
);
CREATE TABLE ton_authority_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  request_id uuid NOT NULL,
  reviewer text NOT NULL,
  action text NOT NULL,
  context_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ton_transport_nonces(nonce uuid PRIMARY KEY,expires_at timestamptz NOT NULL);
CREATE INDEX ton_transport_nonce_expiry ON ton_transport_nonces(expires_at);
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
COMMIT;
