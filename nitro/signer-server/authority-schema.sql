-- Dedicated authority database. Apply as its owner, outside the API database.
-- The API and signer runtime identities must have no access to this table.
CREATE TABLE signer_authority_approvals (
  reference text PRIMARY KEY,
  context jsonb NOT NULL,
  max_fee_lamports bigint NOT NULL CHECK(max_fee_lamports >= 0),
  expires_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  request_hash text,
  capability jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((request_hash IS NULL) = (capability IS NULL))
);
CREATE UNIQUE INDEX signer_authority_intent_unique
  ON signer_authority_approvals ((context->>'tenantId'), (context->>'intentId'))
  WHERE context->>'operation' = 'sign';
REVOKE ALL ON signer_authority_approvals FROM PUBLIC;
-- Grant the authority runtime SELECT and UPDATE(request_hash, capability).
-- A separate approval administrator may INSERT/revoke approvals. Grant the
-- API neither privilege. Do not expose an approval-writing API under its key.
