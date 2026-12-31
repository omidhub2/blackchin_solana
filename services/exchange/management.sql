BEGIN;
ALTER TABLE exchange_admin_audit ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE exchange_admin_audit ADD COLUMN IF NOT EXISTS staff_actor uuid;
CREATE TABLE IF NOT EXISTS exchange_referral_rules (
 id integer PRIMARY KEY CHECK(id=1),commission_bps integer NOT NULL CHECK(commission_bps BETWEEN 0 AND 10000),
 enabled boolean NOT NULL DEFAULT false,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO exchange_referral_rules VALUES(1,0,false,now()) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS exchange_referrals (
 invited_user uuid PRIMARY KEY REFERENCES walwel_users(id),referrer_user uuid NOT NULL REFERENCES walwel_users(id),
 created_at timestamptz NOT NULL DEFAULT now(),CHECK(invited_user<>referrer_user)
);
CREATE TABLE IF NOT EXISTS exchange_commissions (
 id bigserial PRIMARY KEY,referrer_user uuid NOT NULL REFERENCES walwel_users(id),
 trade_reference text NOT NULL UNIQUE,asset_symbol text NOT NULL,
 trading_fee_atomic numeric(78,0) NOT NULL CHECK(trading_fee_atomic>=0),
 commission_bps integer NOT NULL CHECK(commission_bps BETWEEN 0 AND 10000),
 amount_atomic numeric(78,0) GENERATED ALWAYS AS (trunc(trading_fee_atomic*commission_bps/10000)) STORED,
 created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON exchange_referral_rules,exchange_referrals,exchange_commissions FROM PUBLIC;
GRANT SELECT,UPDATE ON exchange_referral_rules TO exchange_api;
GRANT SELECT ON exchange_referrals,exchange_commissions TO exchange_api;
COMMIT;
