-- Let the tenant runtime validate only its signed credential's
-- withdrawal scopes without exposing the global credential table.
CREATE OR REPLACE FUNCTION private.can_issue_tenant_withdrawal_approval(
    requested_tenant_id BIGINT,
    requested_credential_id BIGINT,
    require_approval_scope BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $function$
DECLARE
    claims JSONB;
BEGIN
    IF requested_tenant_id IS NULL
       OR requested_credential_id IS NULL
       OR require_approval_scope IS DISTINCT FROM TRUE THEN
        RETURN FALSE;
    END IF;

    -- Require the signed request context and bind the function call to the
    -- exact tenant and credential authenticated by the API middleware.
    IF private.current_tenant_id() IS DISTINCT FROM requested_tenant_id THEN
        RETURN FALSE;
    END IF;

    claims := current_setting('app.tenant_context', TRUE)::JSONB;
    IF claims->>'credentialId' IS DISTINCT FROM requested_credential_id::TEXT THEN
        RETURN FALSE;
    END IF;

    -- Keep revocation/status/scope validation atomic with the approval INSERT.
    -- FOR SHARE prevents a concurrent credential or tenant status update until
    -- the surrounding statement transaction completes.
    PERFORM 1
      FROM public.tenant_api_credentials AS c
      INNER JOIN public.tenants AS t ON t.id = c.tenant_id
     WHERE c.tenant_id = requested_tenant_id
       AND c.id = requested_credential_id
       AND c.status = 'active'
       AND c.revoked_at IS NULL
       AND (c.expires_at IS NULL OR c.expires_at > statement_timestamp())
       AND t.status = 'active'
       AND c.scopes @> ARRAY['withdrawals:submit']::TEXT[]
       AND (
           NOT require_approval_scope
           OR c.scopes @> ARRAY['withdrawals:approve']::TEXT[]
       )
     FOR SHARE OF c, t;

    RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION private.can_issue_tenant_withdrawal_approval(BIGINT, BIGINT, BOOLEAN) FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO blackchin_tenant_runtime;
GRANT EXECUTE ON FUNCTION private.can_issue_tenant_withdrawal_approval(BIGINT, BIGINT, BOOLEAN)
    TO blackchin_tenant_runtime;
