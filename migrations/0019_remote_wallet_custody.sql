-- Existing rows retain their legacy custody and encrypted material.
ALTER TABLE hd_wallets ADD COLUMN IF NOT EXISTS custody_provider text NOT NULL DEFAULT 'legacy';
ALTER TABLE hd_wallets ALTER COLUMN mnemonic_encrypted DROP NOT NULL;
ALTER TABLE hd_wallets ALTER COLUMN mnemonic_iv DROP NOT NULL;
ALTER TABLE hd_wallets ALTER COLUMN mnemonic_auth_tag DROP NOT NULL;
ALTER TABLE hd_wallets ADD CONSTRAINT hd_wallet_custody_material CHECK (
  (custody_provider = 'legacy' AND mnemonic_encrypted IS NOT NULL AND mnemonic_iv IS NOT NULL AND mnemonic_auth_tag IS NOT NULL)
  OR (custody_provider = 'rust-remote' AND mnemonic_encrypted IS NULL AND mnemonic_iv IS NULL AND mnemonic_auth_tag IS NULL
      AND recovery_token_hash IS NULL AND recovery_token_expires_at IS NULL)
);
