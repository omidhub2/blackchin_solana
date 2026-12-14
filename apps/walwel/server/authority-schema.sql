-- Apply once to the dedicated Authority DB after its existing review schema.
-- Does not remove human approval for any corporate tenant.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
ALTER TABLE signer_authority_approvals DROP CONSTRAINT signer_authority_approvals_authorization_mode_check;
ALTER TABLE signer_authority_approvals ADD CONSTRAINT signer_authority_approvals_authorization_mode_check
  CHECK(authorization_mode IN ('manual','collection','walwel'));
CREATE OR REPLACE FUNCTION public.prepare_walwel_approval(ref text,ctx jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF ctx->>'operation' NOT IN ('create','derive','sign','lookup-intent') THEN RAISE EXCEPTION 'Invalid Walwel operation'; END IF;
  INSERT INTO public.signer_authority_approvals(reference,context,max_fee_lamports,expires_at,authorization_mode)
    VALUES(ref,ctx,5000,clock_timestamp()+interval '90 seconds','walwel') ON CONFLICT(reference) DO UPDATE
      SET expires_at=clock_timestamp()+interval '90 seconds'
      WHERE signer_authority_approvals.authorization_mode='walwel' AND signer_authority_approvals.enabled
        AND signer_authority_approvals.context=EXCLUDED.context
        AND (signer_authority_approvals.request_hash IS NULL OR ctx->>'operation' IN ('derive','lookup-intent'));
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_walwel_approval(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_walwel_approval(text,jsonb) TO "blackchin-authority";
COMMIT;
