-- Preserve existing idempotency and wallet-lock semantics. Old ambiguous
-- processing rows are deliberately NOT reclassified without signer evidence.
ALTER TABLE api_idempotency_keys
  ADD COLUMN workflow_stage text NOT NULL DEFAULT 'reserved',
  ADD COLUMN last_error_code text,
  ADD COLUMN workflow_history jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE api_idempotency_keys SET workflow_stage=status WHERE status IN ('completed','failed');
ALTER TABLE api_idempotency_keys ADD CONSTRAINT withdrawal_workflow_stage_values
  CHECK (workflow_stage IN ('reserved','authorizing','awaiting_authority','signing','signed','submitted',
    'completed','failed','authorization_rejected','authority_unavailable','preparation_failed',
    'reconciliation_required','verified_unsigned','authority_review_expired'));

CREATE FUNCTION public.record_withdrawal_workflow() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.workflow_stage IS DISTINCT FROM OLD.workflow_stage
      OR NEW.status IS DISTINCT FROM OLD.status
      OR NEW.transaction_signature IS DISTINCT FROM OLD.transaction_signature THEN
    NEW.workflow_history := COALESCE(OLD.workflow_history, '[]'::jsonb) ||
      jsonb_build_array(jsonb_build_object(
        'stage', NEW.workflow_stage, 'status', NEW.status,
        'errorCode', NEW.last_error_code, 'signature', NEW.transaction_signature,
        'at', clock_timestamp()));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER withdrawal_workflow_history
BEFORE INSERT OR UPDATE ON api_idempotency_keys
FOR EACH ROW WHEN (NEW.operation = 'withdrawal')
EXECUTE FUNCTION public.record_withdrawal_workflow();
