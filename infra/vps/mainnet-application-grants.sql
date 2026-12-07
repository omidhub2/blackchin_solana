-- Run as the migration owner on the NEW Mainnet application database only:
-- psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
--   -v control_login=YOUR_NEW_CONTROL_LOGIN -f infra/vps/mainnet-application-grants.sql
-- Provision that login separately: LOGIN INHERIT BYPASSRLS, NOSUPERUSER,
-- NOCREATEDB, NOCREATEROLE, NOREPLICATION. Never reuse the migration owner.
-- Tenant and deposit logins use the existing roles from 0014/0016.
BEGIN;
SELECT set_config('blackchin.control_login', :'control_login', true);
DO $grants$
DECLARE
  login_name text := current_setting('blackchin.control_login');
  target record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=login_name AND rolcanlogin
    AND rolbypassrls AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication)
    OR login_name=current_user THEN
    RAISE EXCEPTION 'Provision a separate restricted BYPASSRLS control login first';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','private') AND pg_has_role(login_name,c.relowner,'MEMBER')) THEN
    RAISE EXCEPTION 'Control login must not own or inherit application objects';
  END IF;
  -- Prevent CREATE through the default public-schema grant on older PG.
  -- This deployment uses separate migration ownership, not a shared database.
  EXECUTE 'REVOKE CREATE ON SCHEMA public FROM PUBLIC';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),login_name);
  EXECUTE format('GRANT USAGE ON SCHEMA public, private TO %I',login_name);
  FOR target IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    IF target.tablename='schema_migrations' THEN
      EXECUTE format('GRANT SELECT ON public.%I TO %I',target.tablename,login_name);
    ELSIF target.tablename IN ('operational_events','tenant_withdrawal_policy_events','sweep_events',
      'deposit_reconciliation_events','withdrawal_reconciliation_events') THEN
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO %I',target.tablename,login_name);
    ELSIF target.tablename='blockchain_transactions' THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO %I',target.tablename,login_name);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I',target.tablename,login_name);
    END IF;
  END LOOP;
  FOR target IN SELECT sequencename FROM pg_sequences WHERE schemaname='public' LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO %I',target.sequencename,login_name);
  END LOOP;
  EXECUTE format('GRANT SELECT, INSERT ON private.tenant_context_secrets TO %I',login_name);
END;
$grants$;
COMMIT;
