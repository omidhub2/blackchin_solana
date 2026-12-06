-- Run only as the dedicated signer schema owner, with signer stopped and backup verified.
BEGIN;
ALTER TABLE signer_roots DROP CONSTRAINT signer_roots_network_check;
ALTER TABLE signer_roots ADD CONSTRAINT signer_roots_network_check CHECK (network IN ('devnet','mainnet-beta'));
ALTER TABLE signer_roots ADD COLUMN IF NOT EXISTS lifecycle_version bigint NOT NULL DEFAULT 0 CHECK (lifecycle_version >= 0);
ALTER TABLE signer_children ADD COLUMN IF NOT EXISTS lifecycle_version bigint NOT NULL DEFAULT 0 CHECK (lifecycle_version >= 0);
COMMIT;
-- This migration NEVER changes a root network. Mainnet must use a new database,
-- a new Vault Transit key (in a separate Vault namespace/instance), and new authority identity.
