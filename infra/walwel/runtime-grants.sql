-- Apply as the dedicated Walwel database owner AFTER schema creation.
-- Provision walwel_runtime LOGIN separately with a generated password.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO walwel_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON walwel_users,walwel_sessions,walwel_roots,walwel_accounts,walwel_actions,walwel_rate_limits TO walwel_runtime;
GRANT INSERT ON walwel_audit TO walwel_runtime;
GRANT USAGE ON SEQUENCE walwel_audit_id_seq TO walwel_runtime;
GRANT SELECT ON walwel_schema_migrations TO walwel_runtime;
