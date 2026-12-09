-- Apply to the dedicated Authority database as its owner, never to Neon.
BEGIN;
CREATE TABLE authority_review_requests (
  reference text PRIMARY KEY,
  context jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewers text[] NOT NULL DEFAULT '{}',
  max_fee_lamports bigint NOT NULL CHECK (max_fee_lamports BETWEEN 0 AND 1000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  reviewed_at timestamptz
);
CREATE TABLE authority_review_audit (
  id bigserial PRIMARY KEY, reference text NOT NULL,
  reviewer text NOT NULL, action text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE authority_reviewer_totp (
  username text PRIMARY KEY, last_step bigint NOT NULL
);
REVOKE ALL ON authority_review_requests, authority_review_audit, authority_reviewer_totp FROM PUBLIC;
-- Replace these existing OS peer roles only if your deployment uses different names.
GRANT SELECT ON authority_review_requests TO "blackchin-authority";
GRANT INSERT(reference,context,max_fee_lamports) ON authority_review_requests TO "blackchin-authority";
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='blackchin-authority-review') THEN
    CREATE ROLE "blackchin-authority-review" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
GRANT CONNECT ON DATABASE blackchin_authority_mainnet TO "blackchin-authority-review";
GRANT USAGE ON SCHEMA public TO "blackchin-authority-review";
GRANT SELECT ON authority_review_requests TO "blackchin-authority-review";
GRANT UPDATE(status,reviewers,reviewed_at) ON authority_review_requests TO "blackchin-authority-review";
GRANT INSERT(reference,context,max_fee_lamports,expires_at) ON signer_authority_approvals TO "blackchin-authority-review";
GRANT INSERT ON authority_review_audit TO "blackchin-authority-review";
GRANT USAGE ON SEQUENCE authority_review_audit_id_seq TO "blackchin-authority-review";
GRANT SELECT,INSERT,UPDATE ON authority_reviewer_totp TO "blackchin-authority-review";
COMMIT;
