import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDemoReceiptStore, createWebhookDemoReceiver } from '../src/infrastructure/webhooks/demo-receiver.js';
import { buildSignatureHeader } from '../src/infrastructure/webhooks/webhook-signature.js';

test('real HTTP webhook verifies HMAC, rejects tampering, deduplicates concurrent delivery and persists receipts', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blackchin-receipts-'));
  const filename = path.join(directory, 'receipts.jsonl'), secret = 'fixture-only-secret-'.repeat(3), token = 'a'.repeat(64);
  const store = await createDemoReceiptStore(filename);
  const server = createWebhookDemoReceiver({ secret, readToken: token, store });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const eventId = randomUUID(), eventType = 'withdrawal.failed';
  const body = JSON.stringify({ eventType, status: 'failed', reservationReleased: true, idempotencyKey: 'fixture-payment-key' });
  const headers = { 'x-blackchin-event-id': eventId, 'x-blackchin-event-type': eventType,
    'x-blackchin-signature': buildSignatureHeader({ secret, eventId, body }), 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/events', { method: 'POST', headers, body: body.replace('failed', 'completed') })).status, 401);
  const results = await Promise.all([1, 2].map(() => fetch(base + '/events', { method: 'POST', headers, body }).then(r => r.json())));
  assert.equal(results.filter(r => r.duplicate === false).length, 1);
  assert.equal(results.filter(r => r.duplicate === true).length, 1);
  assert.equal((await fetch(base + '/receipts')).status, 401);
  const receipts = await (await fetch(base + '/receipts', { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.equal(receipts.items.length, 1); assert.equal(receipts.items[0].verified, true);
  assert.equal(receipts.items[0].payload.status, 'failed');
  const restarted = await createDemoReceiptStore(filename);
  assert.equal(restarted.list().length, 1);
  assert.equal(await restarted.append(receipts.items[0]), false);
  const stale = { ...headers, 'x-blackchin-signature': buildSignatureHeader({ secret, eventId, body, timestamp: 1 }) };
  assert.equal((await fetch(base + '/events', { method: 'POST', headers: stale, body })).status, 401);
  assert.equal((await fetch(base + '/events', { method: 'POST', headers: { ...headers, 'x-blackchin-event-type': 'withdrawal.confirmed' }, body })).status, 400);
});
