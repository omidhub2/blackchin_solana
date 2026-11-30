-- Let tenant API requests check active sweeps under the same per-wallet
-- transaction advisory lock used by the sweep planner.
GRANT SELECT ON public.sweep_jobs TO blackchin_tenant_runtime;

ALTER TABLE public.sweep_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_access ON public.sweep_jobs;
DROP POLICY IF EXISTS tenant_isolation ON public.sweep_jobs;
CREATE POLICY tenant_access ON public.sweep_jobs AS PERMISSIVE FOR SELECT
    TO blackchin_tenant_runtime
    USING (tenant_id = private.current_tenant_id());
CREATE POLICY tenant_isolation ON public.sweep_jobs AS RESTRICTIVE FOR SELECT
    TO blackchin_tenant_runtime
    USING (tenant_id = private.current_tenant_id());

-- The sweeper can check for a tenant/legacy withdrawal reservation before it
-- plans or executes a sweep. It receives no credential or response columns.
GRANT SELECT (tenant_id, network, wallet_public_key, operation, status)
    ON public.api_idempotency_keys TO blackchin_sweeper_runtime;

COMMENT ON TABLE public.sweep_jobs IS
    'Active sweep plans reserve their source wallet against concurrent withdrawals; finalized/failed jobs release that reservation.';
