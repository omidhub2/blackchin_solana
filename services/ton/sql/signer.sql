BEGIN;
CREATE TABLE ton_signer_instance (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  chain_id text NOT NULL CHECK(chain_id='-239')
);
CREATE TABLE ton_signer_roots (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  envelope jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id)
);
CREATE TABLE ton_signer_grants (jti uuid PRIMARY KEY,request_id uuid NOT NULL);
CREATE TABLE ton_transport_nonces(nonce uuid PRIMARY KEY,expires_at timestamptz NOT NULL);
CREATE INDEX ton_transport_nonce_expiry ON ton_transport_nonces(expires_at);
CREATE TABLE ton_signer_intents (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  context_hash text NOT NULL,
  result jsonb,
  cancelled boolean NOT NULL DEFAULT false,
  cancelled_reason text CHECK(cancelled_reason IN('expired','authority_rejected')),
  CHECK((cancelled AND result IS NULL) OR (NOT cancelled AND result IS NOT NULL)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
COMMIT;
