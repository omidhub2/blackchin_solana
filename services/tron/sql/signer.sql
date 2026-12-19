-- Private per-network custody DB. Only the isolated signer connects here.
CREATE TABLE tron_signer_instance(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),network_id text UNIQUE NOT NULL,chain_id text NOT NULL);
CREATE TABLE tron_transport_nonces(nonce text PRIMARY KEY,expires_at timestamptz NOT NULL);
REVOKE ALL ON tron_transport_nonces FROM PUBLIC;
CREATE TABLE tron_signer_roots(network_id text NOT NULL REFERENCES tron_signer_instance(network_id),tenant_id text NOT NULL,id uuid NOT NULL,envelope jsonb NOT NULL,first_address text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(network_id,tenant_id,id));
CREATE TABLE tron_signer_intents(network_id text NOT NULL REFERENCES tron_signer_instance(network_id),tenant_id text NOT NULL,id uuid NOT NULL,context_hash text NOT NULL,status text NOT NULL CHECK(status IN('completed','cancelled')),result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(network_id,tenant_id,id));
CREATE TABLE tron_signer_grants(jti uuid PRIMARY KEY,request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON tron_signer_instance,tron_signer_roots,tron_signer_intents,tron_signer_grants FROM PUBLIC;
