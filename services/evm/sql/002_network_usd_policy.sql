-- Additive migration. Original business.sql and recorded checksum stay intact.
CREATE TABLE evm_network_policies(
 network_id text NOT NULL REFERENCES evm_instance(network_id), tenant_id text NOT NULL,
 enabled boolean NOT NULL DEFAULT false, frozen boolean NOT NULL DEFAULT true,
 max_single_usd_micro numeric(78,0) NOT NULL CHECK(max_single_usd_micro>0),
 daily_usd_micro numeric(78,0) NOT NULL CHECK(daily_usd_micro>=max_single_usd_micro),
 max_fee numeric(78,0) NOT NULL CHECK(max_fee>0), version bigint NOT NULL DEFAULT 1,
 PRIMARY KEY(network_id,tenant_id));
CREATE TABLE evm_usd_reservations(
 network_id text NOT NULL,tenant_id text NOT NULL,withdrawal_id uuid NOT NULL,
 usd_micro numeric(78,0) NOT NULL CHECK(usd_micro>0), quote jsonb NOT NULL,
 PRIMARY KEY(network_id,tenant_id,withdrawal_id),
 FOREIGN KEY(network_id,tenant_id,withdrawal_id) REFERENCES evm_withdrawals(network_id,tenant_id,id));
CREATE TRIGGER evm_usd_reservation_immutable BEFORE UPDATE OR DELETE ON evm_usd_reservations FOR EACH ROW EXECUTE FUNCTION evm_append_only();
REVOKE ALL ON evm_network_policies,evm_usd_reservations FROM PUBLIC;
