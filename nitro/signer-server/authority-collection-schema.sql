-- Apply ONCE in blackchin_authority_mainnet after authority-review-schema.sql.
BEGIN;
ALTER TABLE signer_authority_approvals ADD COLUMN authorization_mode text NOT NULL DEFAULT 'manual'
  CHECK (authorization_mode IN ('manual','collection'));
ALTER TABLE authority_review_requests ADD COLUMN grant_expires_at timestamptz;
ALTER TABLE authority_review_audit ADD COLUMN details jsonb NOT NULL DEFAULT '{}'::jsonb;
GRANT UPDATE(grant_expires_at) ON authority_review_requests TO "blackchin-authority-review";

-- This function can create only collection-labelled rows. The Authority must
-- independently recheck the public signer registry even when replaying one.
CREATE FUNCTION public.prepare_collection_approval(ref text, ctx jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF ctx->>'operation' IS DISTINCT FROM 'sign' OR (ctx->>'accountIndex')::bigint <= 0
     OR ctx->>'tenantId' IS NULL OR ctx->>'intentId' IS NULL THEN
    RAISE EXCEPTION 'Invalid collection context';
  END IF;
  INSERT INTO public.signer_authority_approvals(reference,context,max_fee_lamports,expires_at,authorization_mode)
    VALUES(ref,ctx,5000,clock_timestamp()+interval '2 minutes','collection')
    ON CONFLICT(reference) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_collection_approval(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_collection_approval(text,jsonb) TO "blackchin-authority";
COMMIT;
