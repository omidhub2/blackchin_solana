import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { emitEvent, claimDueEvents, markDelivered, markFailed } from '../src/infrastructure/database/webhook-outbox.repository.js';

test('crashed delivery is reclaimed and stale worker cannot acknowledge the replacement lease', { skip: process.env.RUN_HARDENING_DB_TESTS !== '1' }, async () => {
  const client = new pg.Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try {
    await client.query('CREATE TEMP TABLE webhook_outbox (LIKE public.webhook_outbox INCLUDING ALL)');
    await emitEvent(client, {eventType:'withdrawal.confirmed',network:'devnet',payload:{amountLamports:'1000'}});
    const [first] = await claimDueEvents(client,{limit:1});
    assert.ok(first.deliveryToken);
    await client.query("UPDATE webhook_outbox SET lease_expires_at=now()-interval '1 second'");
    const [second] = await claimDueEvents(client,{limit:1});
    assert.equal(second.eventId,first.eventId);
    assert.notEqual(second.deliveryToken,first.deliveryToken);
    assert.equal(await markDelivered(client,first.id,{httpStatus:204,deliveryToken:first.deliveryToken}),null);
    assert.equal(await markFailed(client,first.id,{deliveryToken:first.deliveryToken}),null);
    assert.equal((await markDelivered(client,second.id,{httpStatus:204,deliveryToken:second.deliveryToken})).status,'delivered');
    assert.deepEqual(await claimDueEvents(client),[]);
    await emitEvent(client,{eventType:'withdrawal.failed',network:'devnet',maxAttempts:1,payload:{amountLamports:'1'}});
    const [last] = await claimDueEvents(client,{limit:1});
    await client.query("UPDATE webhook_outbox SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[last.id]);
    assert.deepEqual(await claimDueEvents(client,{limit:1}),[]);
    assert.equal((await client.query('SELECT status FROM webhook_outbox WHERE id=$1',[last.id])).rows[0].status,'discarded');
  } finally { await client.end(); }
});
