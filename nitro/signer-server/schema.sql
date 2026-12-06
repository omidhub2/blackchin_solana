-- Apply only to a dedicated signer database with a dedicated owner login.
-- The API login must have no access to this database or its credentials.
CREATE TABLE signer_roots (
  tenant_id text NOT NULL,
  wallet_id text NOT NULL,
  network text NOT NULL CHECK (network IN ('devnet','mainnet-beta')),
  envelope jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  lifecycle_version bigint NOT NULL DEFAULT 0 CHECK (lifecycle_version >= 0),
  PRIMARY KEY (tenant_id, wallet_id)
);
CREATE TABLE signer_requests (
  nonce text PRIMARY KEY,
  payload_hash text NOT NULL,
  response text,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON signer_roots, signer_requests FROM PUBLIC;

CREATE TABLE signer_children (
  tenant_id text NOT NULL,
  wallet_id text NOT NULL,
  account_index bigint NOT NULL CHECK (account_index BETWEEN 0 AND 2147483647),
  public_key text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  lifecycle_version bigint NOT NULL DEFAULT 0 CHECK (lifecycle_version >= 0),
  PRIMARY KEY(tenant_id,wallet_id,account_index),
  FOREIGN KEY(tenant_id,wallet_id) REFERENCES signer_roots(tenant_id,wallet_id)
);
CREATE TABLE signer_intents (
  tenant_id text NOT NULL,
  intent_id text NOT NULL,
  nonce text NOT NULL UNIQUE REFERENCES signer_requests(nonce),
  PRIMARY KEY(tenant_id,intent_id)
);
REVOKE ALL ON signer_children, signer_intents FROM PUBLIC;
