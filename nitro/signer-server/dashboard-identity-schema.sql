-- Apply as the local Authority database owner. No access granted to API roles.
BEGIN;
CREATE TABLE dashboard_identity_users (
  id text PRIMARY KEY,email text NOT NULL UNIQUE,display_name text NOT NULL,
  role text NOT NULL CHECK(role IN ('admin','operator','viewer')),
  password_hash text NOT NULL,totp_envelope jsonb NOT NULL,totp_last_step bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dashboard_identity_sessions (
  id uuid PRIMARY KEY,token_hash bytea NOT NULL UNIQUE,csrf_token_hash bytea NOT NULL,
  user_id text NOT NULL REFERENCES dashboard_identity_users(id),
  expires_at timestamptz NOT NULL,revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON dashboard_identity_users,dashboard_identity_sessions FROM PUBLIC;
GRANT SELECT ON dashboard_identity_users TO "blackchin-authority-review";
GRANT UPDATE(totp_last_step) ON dashboard_identity_users TO "blackchin-authority-review";
GRANT SELECT,INSERT,UPDATE,DELETE ON dashboard_identity_sessions TO "blackchin-authority-review";
COMMIT;
