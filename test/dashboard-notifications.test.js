import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { dashboardNotifications } from '../src/infrastructure/database/dashboard-notifications.repository.js';

test('notification projection deduplicates deposits, counts beyond the display limit and keeps tenant wallets separate', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE TABLE webhook_outbox(id bigserial,event_type text,tenant_id bigint,network text,
    wallet_public_key text,hd_wallet_id bigint,payload jsonb,created_at timestamptz DEFAULT now());
    CREATE TABLE operational_events(LIKE webhook_outbox INCLUDING DEFAULTS);
    INSERT INTO webhook_outbox(event_type,tenant_id,network,wallet_public_key,payload,created_at) VALUES
    ('deposit.detected',1,'mainnet-beta','wallet-a','{"signature":"same-tx","amountLamports":"1000000"}',now()-interval '2 minutes'),
    ('deposit.confirmed',1,'mainnet-beta','wallet-a','{"signature":"same-tx","amountLamports":"1000000"}',now()-interval '1 minute'),
    ('deposit.credited',1,'mainnet-beta','wallet-a','{"signature":"same-tx","amountLamports":"1000000"}',now()),
    ('deposit.credited',2,'mainnet-beta','wallet-b','{"signature":"same-tx"}',now()),
    ('withdrawal.failed',1,'mainnet-beta','wallet-a','{"idempotencyKey":"withdrawal-failed-001"}',now()),
    ('deposit.detected',1,'mainnet-beta','wallet-a','{"signature":"expired"}',now()-interval '8 days'),
    ('transaction.under_review',1,'mainnet-beta','wallet-a','{"demo":true}',now());
    INSERT INTO webhook_outbox(event_type,tenant_id,network,wallet_public_key,payload)
      SELECT 'wallet.child.created',1,'mainnet-beta','child-'||n,'{}'::jsonb FROM generate_series(1,60) n;`);
  const first = await dashboardNotifications(db);
  assert.equal(first.counts.deposits, 2);
  assert.equal(first.counts.withdrawals, 1);
  assert.equal(first.counts['child-wallets'], 60);
  assert.equal(first.counts.transactions, undefined);
  assert.equal(first.items.length, 50);
  const seen = first.watermark;
  const after = await dashboardNotifications(db, { deposits: seen, 'child-wallets': seen });
  assert.equal(after.counts.deposits, undefined);
  assert.equal(after.counts.withdrawals, 1);
  assert.equal(after.items[0].payload.idempotencyKey, 'withdrawal-failed-001');
  await assert.rejects(dashboardNotifications(db, { deposits: 'invalid' }), /Invalid notification cursor/);
});
