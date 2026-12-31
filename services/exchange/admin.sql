BEGIN;
CREATE TABLE IF NOT EXISTS exchange_admins (
 user_id uuid PRIMARY KEY REFERENCES walwel_users(id),
 role text NOT NULL CHECK(role IN('administrator','support','auditor')),
 active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS exchange_admin_audit (
 id bigserial PRIMARY KEY,actor_id uuid NOT NULL REFERENCES walwel_users(id),
 event text NOT NULL,target text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS exchange_verifications (
 user_id uuid PRIMARY KEY REFERENCES walwel_users(id),
 status text NOT NULL CHECK(status IN('submitted','approved','rejected')),
 version integer NOT NULL DEFAULT 1,reason text NOT NULL DEFAULT '',
 evidence jsonb,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE exchange_verifications ADD COLUMN IF NOT EXISTS evidence jsonb;
REVOKE ALL ON exchange_admins,exchange_admin_audit,exchange_verifications FROM PUBLIC;
REVOKE ALL ON SEQUENCE exchange_admin_audit_id_seq FROM PUBLIC;
GRANT SELECT ON exchange_admins TO exchange_api;
GRANT SELECT,INSERT ON exchange_admin_audit TO exchange_api;
GRANT USAGE,SELECT ON SEQUENCE exchange_admin_audit_id_seq TO exchange_api;
GRANT SELECT,INSERT,UPDATE ON exchange_verifications TO exchange_api;
COMMIT;
