-- Run only as the dedicated signer schema owner, with signer stopped and backup verified.
BEGIN;
ALTER TABLE signer_roots DROP CONSTRAINT signer_roots_network_check;
ALTER TABLE signer_roots ADD CONSTRAINT signer_roots_network_check CHECK (network IN ('devnet','mainnet-beta'));
COMMIT;
-- This migration NEVER changes a root network. Mainnet must use a new database,
-- a new Vault Transit key (in a separate Vault namespace/instance), and new authority identity.
