-- Public signing context only: required to recover an intent after a lost response.
ALTER TABLE api_idempotency_keys ADD COLUMN signing_context jsonb;
