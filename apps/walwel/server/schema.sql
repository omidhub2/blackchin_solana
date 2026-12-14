-- Dedicated Walwel database. Never apply this to the signer database.
CREATE TABLE walwel_users (
  id uuid PRIMARY KEY,email text NOT NULL UNIQUE,display_name text NOT NULL,
  password_hash text NOT NULL,recovery_hash text NOT NULL,activation_hash text,
  status text NOT NULL CHECK(status IN ('pending_backup','pending_mfa','active')),
  totp_envelope jsonb,totp_last_step bigint,auth_version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE walwel_sessions (
  token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES walwel_users(id),
  csrf_hash text NOT NULL,auth_version bigint NOT NULL,mfa_verified boolean NOT NULL,
  expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE walwel_roots (
  id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES walwel_users(id),label text NOT NULL,
  chain text NOT NULL,network text NOT NULL,core_hd_id text UNIQUE,
  state text NOT NULL DEFAULT 'creating' CHECK(state IN ('creating','provisioning','active','under_review')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE walwel_accounts (
  id uuid PRIMARY KEY,root_id uuid NOT NULL REFERENCES walwel_roots(id),user_id uuid NOT NULL REFERENCES walwel_users(id),
  chain text NOT NULL,network text NOT NULL,public_key text NOT NULL UNIQUE,account_index integer NOT NULL CHECK(account_index>=0),
  kind text NOT NULL DEFAULT 'hd_child' CHECK(kind IN ('hd_child','hot')),
  created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(root_id,account_index)
);
CREATE TABLE walwel_actions (
  id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES walwel_users(id),kind text NOT NULL,
  request jsonb NOT NULL,state text NOT NULL DEFAULT 'prepared',result jsonb,
  mfa_step bigint NOT NULL,auth_version bigint NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT(now()+interval '10 minutes'),
  created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX walwel_one_pending_send ON walwel_actions((request->>'accountId'))
  WHERE kind='send' AND state IN ('executing','under_review');
CREATE TABLE walwel_rate_limits (key text PRIMARY KEY,count integer NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE walwel_audit (id bigserial PRIMARY KEY,user_id uuid,event text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX walwel_sessions_user ON walwel_sessions(user_id);
CREATE INDEX walwel_accounts_user ON walwel_accounts(user_id,root_id);
CREATE INDEX walwel_actions_user ON walwel_actions(user_id,created_at DESC);
REVOKE ALL ON walwel_users,walwel_sessions,walwel_roots,walwel_accounts,walwel_actions,walwel_rate_limits,walwel_audit FROM PUBLIC;
