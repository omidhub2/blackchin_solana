CREATE TABLE exchange_child_requests (
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES walwel_users(id),network_id text NOT NULL,
 core_root_id text NOT NULL,state text NOT NULL CHECK(state IN('requesting','processing','completed','uncertain','failed')),
 operation_id text,account_index bigint,result jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,network_id)
);
CREATE TABLE exchange_child_accounts (
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES walwel_users(id),network_id text NOT NULL,
 core_root_id text NOT NULL,core_account_id text NOT NULL,account_index bigint NOT NULL,address text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,network_id),UNIQUE(network_id,core_account_id),UNIQUE(network_id,core_root_id,account_index)
);
REVOKE ALL ON exchange_child_requests,exchange_child_accounts FROM PUBLIC;
