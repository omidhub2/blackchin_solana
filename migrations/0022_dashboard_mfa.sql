ALTER TABLE dashboard_users ADD COLUMN totp_envelope jsonb;
ALTER TABLE dashboard_users ADD COLUMN totp_last_step bigint;
ALTER TABLE dashboard_sessions ADD COLUMN mfa_verified boolean NOT NULL DEFAULT false;
