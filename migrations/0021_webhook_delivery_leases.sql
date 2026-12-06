-- Reclaim interrupted deliveries and fence acknowledgements from old workers.
ALTER TABLE webhook_outbox ADD COLUMN delivery_token uuid;
ALTER TABLE webhook_outbox ADD COLUMN lease_expires_at timestamptz;
-- Old workers cannot acknowledge claims after this migration. Restart workers
-- during deployment; interrupted rows are deliberately made immediately due.
UPDATE webhook_outbox SET status='pending', next_attempt_at=NOW()
WHERE status='delivering';
CREATE INDEX idx_webhook_expired_delivery ON webhook_outbox(lease_expires_at)
WHERE status='delivering';
