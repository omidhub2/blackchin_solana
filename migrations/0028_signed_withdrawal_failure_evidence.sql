-- Preserve immutable signed identity; permit terminal failure only with matching
-- append-only reconciliation evidence inserted atomically before the UPDATE.
-- This replaces the unconditional signed-failure ban; no trigger is disabled,
-- no historical migration/checksum, role privilege or existing row is changed.

CREATE OR REPLACE FUNCTION enforce_idempotency_reservation_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.tenant_credential_id IS DISTINCT FROM OLD.tenant_credential_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
       OR NEW.wallet_public_key IS DISTINCT FROM OLD.wallet_public_key
       OR NEW.operation IS DISTINCT FROM OLD.operation
       OR NEW.network IS DISTINCT FROM OLD.network
       OR NEW.to_public_key IS DISTINCT FROM OLD.to_public_key
       OR NEW.amount_lamports IS DISTINCT FROM OLD.amount_lamports
       OR NEW.approval_reference IS DISTINCT FROM OLD.approval_reference
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION
            'idempotency request identity is immutable (row id %)', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.transaction_signature IS DISTINCT FROM OLD.transaction_signature
       AND (OLD.transaction_signature IS NOT NULL OR OLD.status <> 'processing') THEN
        RAISE EXCEPTION
            'a transaction signature may only be persisted once while processing (row id %)',
            OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD.response_json IS NOT NULL
       AND NEW.response_json IS DISTINCT FROM OLD.response_json THEN
        RAISE EXCEPTION
            'a completed idempotency response cannot be replaced (row id %)',
            OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.response_json IS DISTINCT FROM OLD.response_json
       AND (OLD.status <> 'processing' OR NEW.status <> 'completed') THEN
        RAISE EXCEPTION
            'an idempotency response may only be stored when completing a processing request (row id %)',
            OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD.operation = 'withdrawal'
       AND OLD.transaction_signature IS NOT NULL
       AND OLD.status = 'processing'
       AND NEW.status = 'failed' THEN
      IF NOT EXISTS (
           SELECT 1 FROM public.withdrawal_reconciliation_events e
           WHERE e.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
             AND e.idempotency_key = OLD.idempotency_key
             AND e.network = OLD.network AND e.signature = OLD.transaction_signature
             AND (
                 (e.outcome = 'finalized_failure'
                  AND e.details->>'confirmationStatus' = 'finalized'
                  AND e.details->'transactionError' IS NOT NULL
                  AND e.details->'transactionError' <> 'null'::jsonb)
                 OR
                 (OLD.network = 'mainnet-beta' AND e.outcome = 'unknown'
                  AND NEW.last_error_code = 'SIGNED_TRANSACTION_EXPIRED_NOT_FOUND'
                  AND e.details->>'code' = NEW.last_error_code
                  AND e.details->>'resolvedStatus' = 'failed'
                  AND e.details->>'resolution' = 'expired_signed_transaction_not_found'
                  AND e.details->>'signature' = OLD.transaction_signature
                  AND e.details->>'messageSha256' = OLD.signing_context->>'messageSha256'
                  AND e.details->>'messageSha256' ~ '^[a-f0-9]{64}$'
                  AND clock_timestamp() >= OLD.created_at + interval '15 minutes'
                  AND NOT EXISTS (SELECT 1 FROM public.blockchain_transactions b
                    WHERE b.signature = OLD.transaction_signature)
                  AND NOT EXISTS (SELECT 1 FROM public.tenant_withdrawal_approvals a
                    WHERE a.tenant_id = OLD.tenant_id AND a.approval_reference = OLD.approval_reference
                      AND a.expires_at > clock_timestamp())
                  AND jsonb_typeof(e.details->'snapshots') = 'array'
                  AND jsonb_array_length(e.details->'snapshots') = 2
                  AND e.details->'snapshots'->0->>'endpointOriginSha256' ~ '^[a-f0-9]{64}$'
                  AND e.details->'snapshots'->1->>'endpointOriginSha256' ~ '^[a-f0-9]{64}$'
                  AND e.details->'snapshots'->0->>'endpointOriginSha256'
                      <> e.details->'snapshots'->1->>'endpointOriginSha256'
                  AND NOT EXISTS (
                      SELECT 1 FROM jsonb_array_elements(e.details->'snapshots') AS snapshots(snapshot)
                      WHERE NOT (snapshot @> '{"canonicalMainnet":true,"blockhashValid":false,
                        "signatureStatus":null,"confirmedTransactionFound":false,
                        "finalizedTransactionFound":false,"firstAvailableBlock":0}'::jsonb)
                         OR COALESCE((snapshot->>'finalizedBlockTime')::numeric, 0)
                            < extract(epoch FROM OLD.created_at) + 900
                  ))
             )
       ) THEN
        RAISE EXCEPTION
            'a signed withdrawal requires matching finalized-failure or expired-archive evidence before failure (row id %)', OLD.id
            USING ERRCODE = 'check_violation';
      END IF;
    END IF;

    IF OLD.operation = 'withdrawal'
       AND NEW.status = 'completed'
       AND NEW.transaction_signature IS NULL THEN
        RAISE EXCEPTION
            'a withdrawal cannot complete without a persisted transaction signature (row id %)',
            OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (OLD.status = 'processing' AND NEW.status IN ('completed', 'failed')) THEN
        RAISE EXCEPTION
            'Invalid idempotency status transition: % -> % (row id %)',
            OLD.status, NEW.status, OLD.id
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$function$;

