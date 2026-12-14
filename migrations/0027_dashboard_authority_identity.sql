-- Public account status only. Canonical credentials, MFA and sessions live in
-- the separate local identity/Authority service after the root-only handoff.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='blackchin_dashboard_review_reader') THEN
    CREATE ROLE blackchin_dashboard_review_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

CREATE VIEW public.dashboard_authority_users WITH (security_barrier=true) AS
SELECT id AS user_id,email,role,status,display_name
FROM public.dashboard_users WHERE status='active';

REVOKE ALL ON public.dashboard_authority_users FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO blackchin_dashboard_review_reader;
GRANT SELECT ON public.dashboard_authority_users TO blackchin_dashboard_review_reader;
