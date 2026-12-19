-- Private per-network Authority DB. The API and signer have no access.
CREATE TABLE tron_authority_instance(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),network_id text UNIQUE NOT NULL,chain_id text NOT NULL);
CREATE TABLE tron_transport_nonces(nonce text PRIMARY KEY,expires_at timestamptz NOT NULL);
REVOKE ALL ON tron_transport_nonces FROM PUBLIC;
CREATE TABLE tron_authority_requests(network_id text NOT NULL REFERENCES tron_authority_instance(network_id),tenant_id text NOT NULL,id uuid NOT NULL,context jsonb NOT NULL,context_hash text NOT NULL,status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','expired')),expires_at timestamptz NOT NULL,reviewer text,capability jsonb,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(network_id,tenant_id,id));
CREATE TABLE tron_authority_audit(id bigserial PRIMARY KEY,network_id text NOT NULL,tenant_id text NOT NULL,request_id uuid NOT NULL,reviewer text NOT NULL,action text NOT NULL,context_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON tron_authority_instance,tron_authority_requests,tron_authority_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE tron_authority_audit_id_seq FROM PUBLIC;
