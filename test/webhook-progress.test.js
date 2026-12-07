import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebhookDeliveryWorker } from '../src/workers/webhook-delivery.worker.js';

test('slow webhook batch updates progress per delivery and clears errors on a healthy retry', async () => {
  let time = 0;
  let claims = 0;
  let failed = false;
  const worker = createWebhookDeliveryWorker({ db: {}, batchSize: 2, now: () => time,
    endpoint: 'https://hooks.example.com', secret: 's'.repeat(64),
    outbox: {
      async claimDueEvents() {
        claims += 1;
        return [{ id: claims, eventId: String(claims), eventType: 'deposit.confirmed',
          payload: {}, deliveryToken: 'lease', attempts: 1, maxAttempts: 8 }];
      },
      async markDelivered() { return true; },
      async markFailed() { failed = true; }
    },
    resolveDestination: async () => {
      time += 10_000;
      if (claims === 1) throw new Error('test delivery failed');
      return { endpointUrl: 'https://hooks.example.com', secret: 's'.repeat(64) };
    },
    fetchImpl: async () => ({ status: 204 })
  });
  await worker.runOnce();
  assert.equal(failed, true);
  assert.equal(worker.metrics.lastError, 'test delivery failed');
  assert.equal(worker.metrics.lastProgressAt, new Date(20_000).toISOString());
  await worker.runOnce();
  assert.equal(worker.metrics.lastError, null);
  assert.equal(worker.metrics.lastProgressAt, new Date(40_000).toISOString());
  assert.equal(worker.metrics.delivered, 3);
});
