BEGIN;
CREATE TABLE ton_instance (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  network_id text NOT NULL CHECK (network_id='ton-mainnet'),
  chain_id text NOT NULL CHECK (chain_id='-239'),
  zerostate_root_hash text NOT NULL
);
CREATE TABLE ton_assets (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  id text PRIMARY KEY,
  symbol text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('native','jetton')),
  decimals integer NOT NULL CHECK (decimals BETWEEN 0 AND 36),
  master_address text,
  code_hash text,
  price_id text,
  enabled boolean NOT NULL DEFAULT false,
  CHECK ((kind='native' AND master_address IS NULL) OR (kind='jetton' AND master_address IS NOT NULL)),
  UNIQUE(network_id,id)
);
CREATE TABLE ton_roots (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  owner_id uuid,
  label text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('hd','hot')),
  status text NOT NULL DEFAULT 'provisioning' CHECK(status IN ('provisioning','active','failed')),
  next_index bigint NOT NULL DEFAULT 0 CHECK(next_index>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id)
);
CREATE TABLE ton_accounts (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  root_id uuid NOT NULL,
  id uuid NOT NULL,
  account_index bigint NOT NULL CHECK(account_index BETWEEN 0 AND 2147483647),
  address text NOT NULL CHECK(address ~ '^0:[0-9a-f]{64}$' AND address <> '0:' || repeat('0',64)),
  wallet_version text NOT NULL CHECK(wallet_version IN ('v4r2','v5r1')),
  public_key text CHECK(public_key ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active',
  is_hot boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id),
  UNIQUE(network_id,address),
  UNIQUE(network_id,tenant_id,root_id,account_index),
  FOREIGN KEY(network_id,tenant_id,root_id) REFERENCES ton_roots(network_id,tenant_id,id)
);
CREATE TABLE ton_withdrawals (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  asset_id text NOT NULL,
  destination text NOT NULL CHECK(destination ~ '^0:[0-9a-f]{64}$' AND destination <> '0:' || repeat('0',64)),
  amount_atomic numeric(78,0) NOT NULL CHECK(amount_atomic>0),
  max_fee_atomic numeric(78,0) NOT NULL CHECK(max_fee_atomic>0),
  status text NOT NULL CHECK(status IN ('awaiting_authority','signing','signed','broadcasting','processing','under_review','confirmed','failed','expired')),
  signing_context jsonb NOT NULL,
  signed_boc text,
  message_hash text,
  normalized_message_hash text,
  transaction_hash text,
  trace_id text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id),
  UNIQUE(network_id,tenant_id,idempotency_key),
  FOREIGN KEY(network_id,tenant_id,account_id) REFERENCES ton_accounts(network_id,tenant_id,id),
  FOREIGN KEY(network_id,asset_id) REFERENCES ton_assets(network_id,id),
  CHECK((signed_boc IS NULL)=(message_hash IS NULL)),
  CHECK((signed_boc IS NULL)=(normalized_message_hash IS NULL)),
  CHECK(status NOT IN('signed','broadcasting','processing') OR signed_boc IS NOT NULL),
  CHECK(status<>'expired' OR signed_boc IS NULL),
  CHECK(status<>'confirmed' OR (transaction_hash IS NOT NULL AND trace_id IS NOT NULL))
);
CREATE UNIQUE INDEX ton_one_pending_per_account ON ton_withdrawals(network_id,tenant_id,account_id)
WHERE status NOT IN ('confirmed','failed','expired');
CREATE TABLE ton_deposits (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  asset_id text NOT NULL,
  message_hash text NOT NULL,
  transaction_hash text NOT NULL,
  logical_time numeric(30,0) NOT NULL,
  masterchain_seqno bigint NOT NULL,
  amount_atomic numeric(78,0) NOT NULL CHECK(amount_atomic>0),
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,id),
  UNIQUE(network_id,message_hash,account_id,asset_id),
  FOREIGN KEY(network_id,tenant_id,account_id) REFERENCES ton_accounts(network_id,tenant_id,id),
  FOREIGN KEY(network_id,asset_id) REFERENCES ton_assets(network_id,id)
);
CREATE TABLE ton_scanner_cursors (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  account_id uuid NOT NULL,
  asset_id text NOT NULL,
  watched_address text NOT NULL,
  logical_time numeric(30,0) NOT NULL,
  transaction_hash text NOT NULL,
  masterchain_seqno bigint NOT NULL,
  status text NOT NULL CHECK(status IN ('running','quarantined')),
  caught_up boolean NOT NULL DEFAULT false,
  last_polled_at timestamptz,
  verified_head_seqno bigint NOT NULL DEFAULT 0,
  verified_head_time bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,account_id,asset_id)
);
CREATE TABLE ton_seen_transactions (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  account_id uuid NOT NULL,
  watched_address text NOT NULL,
  transaction_hash text NOT NULL,
  logical_time numeric(30,0) NOT NULL,
  normalized_external_hash text,
  masterchain_seqno bigint NOT NULL,
  PRIMARY KEY(network_id,transaction_hash)
);
CREATE TABLE ton_worker_health (
  name text PRIMARY KEY,
  status text NOT NULL,
  last_success timestamptz,
  last_error text
);
CREATE TABLE ton_webhook_outbox (
  event_id uuid PRIMARY KEY,
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  fanned_out_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ton_operations (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN('create','derive')),
  context jsonb NOT NULL,
  context_hash text NOT NULL,
  status text NOT NULL DEFAULT 'awaiting_authority' CHECK(status IN('awaiting_authority','completed','failed','rejected')),
  result jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,id)
);
-- One USD policy applies to the native coin and every enabled Jetton.
-- Amounts are integer micro-dollars; fees are native nano-units.
CREATE TABLE ton_network_policies (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  enabled boolean NOT NULL DEFAULT false,
  frozen boolean NOT NULL DEFAULT true,
  max_single_usd_micro numeric(30,0) NOT NULL CHECK(max_single_usd_micro>0),
  daily_usd_micro numeric(30,0) NOT NULL CHECK(daily_usd_micro>0),
  max_fee numeric(36,0) NOT NULL CHECK(max_fee>0),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id),
  CHECK(daily_usd_micro>=max_single_usd_micro)
);
CREATE TABLE ton_usd_reservations (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  withdrawal_id uuid NOT NULL,
  usd_micro numeric(30,0) NOT NULL CHECK(usd_micro>0),
  quote jsonb NOT NULL,
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(network_id,tenant_id,withdrawal_id),
  FOREIGN KEY(network_id,tenant_id,withdrawal_id) REFERENCES ton_withdrawals(network_id,tenant_id,id)
);
CREATE TABLE ton_destinations (
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  address text NOT NULL CHECK(address ~ '^0:[0-9a-f]{64}$' AND address <> '0:' || repeat('0',64)),
  label text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','active','revoked')),
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(status<>'active' OR (approved_by IS NOT NULL AND approved_by<>created_by)),
  PRIMARY KEY(network_id,tenant_id,address)
);
CREATE TABLE ton_withdrawal_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  withdrawal_id uuid NOT NULL,
  status text NOT NULL,
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(network_id,tenant_id,withdrawal_id) REFERENCES ton_withdrawals(network_id,tenant_id,id)
);
CREATE TABLE ton_transport_nonces (nonce uuid PRIMARY KEY,expires_at timestamptz NOT NULL);
CREATE INDEX ton_transport_nonce_expiry ON ton_transport_nonces(expires_at);
CREATE INDEX ton_operations_pending ON ton_operations(status,created_at);
CREATE INDEX ton_deposits_account ON ton_deposits(network_id,tenant_id,account_id,created_at DESC);
CREATE TABLE ton_webhook_endpoints (
  id uuid PRIMARY KEY,
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text NOT NULL CHECK(tenant_id ~ '^[1-9][0-9]{0,18}$'),
  url text NOT NULL CHECK(url LIKE 'https://%'),
  secret_envelope jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ton_webhook_deliveries (
  event_id uuid NOT NULL REFERENCES ton_webhook_outbox(event_id),
  endpoint_id uuid NOT NULL REFERENCES ton_webhook_endpoints(id),
  attempts integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','sending','delivered','dead')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  delivered_at timestamptz,
  PRIMARY KEY(event_id,endpoint_id)
);
CREATE TABLE ton_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  network_id text NOT NULL CHECK(network_id='ton-mainnet'),
  tenant_id text,
  actor text NOT NULL,
  event text NOT NULL,
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
COMMIT;
