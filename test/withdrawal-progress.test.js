import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyWithdrawal, withdrawalProgress } from '../src/core/withdrawals/withdrawal-progress.js';

test('API progress explicitly separates a pending reservation from terminal outcomes', () => {
  const pending = withdrawalProgress({ status: 'processing', workflowStage: 'reconciliation_required' }, 'fixture-key');
  assert.equal(pending.reservationReleased, false); assert.equal(pending.terminal, false);
  assert.equal(pending.requiresReconciliation, true); assert.equal(pending.nextCheckAfterSeconds, 5);
  for (const status of ['completed', 'failed']) {
    const done = withdrawalProgress({ status }, 'fixture-key');
    assert.equal(done.reservationReleased, true); assert.equal(done.terminal, true);
  }
});
test('notification repeats use the same event ID and carry signed status metadata', async () => {
  const rows = [], db = { async query(_sql, params) { rows.push(params); return { rowCount: 1, rows: [{ id: '1', event_id: params[0] }] }; } };
  const event = { tenantId: '1', network: 'mainnet-beta', walletPublicKey: 'fixture', idempotencyKey: 'fixture-key',
    status: 'failed', signature: 'fixture-signature', amountLamports: '100000' };
  await notifyWithdrawal(db, event); await notifyWithdrawal(db, event);
  assert.equal(rows[0][0], rows[1][0]);
  const payload = JSON.parse(rows[0][6]);
  assert.equal(payload.eventType, 'withdrawal.failed'); assert.equal(payload.reservationReleased, true);
  assert.equal(payload.tenantId, '1'); assert.equal(payload.network, 'mainnet-beta');
});
