import { createHash } from 'node:crypto';
import { emitEvent } from '../../infrastructure/database/webhook-outbox.repository.js';

export function withdrawalProgress(record, key = record.idempotencyKey) {
  const status = record.status ?? (record.sent ? 'completed' : 'processing');
  const workflowStage = record.workflowStage ?? status;
  const terminal = ['completed', 'failed'].includes(status);
  return { ...record, idempotencyKey: key, status, workflowStage, terminal,
    reservationReleased: terminal, nextCheckAfterSeconds: terminal ? null : 5,
    statusUrl: `/api/v1/tenant/withdrawals/${encodeURIComponent(key)}`,
    requiresReconciliation: !terminal && ['reconciliation_required', 'signing', 'signed', 'submitted'].includes(workflowStage) };
}

/** Stable event identity makes repeated reconciliation observations idempotent. */
export async function notifyWithdrawal(db, { tenantId, network, walletPublicKey, idempotencyKey,
  status, workflowStage = status, signature = null, amountLamports, code = null, confirmationStatus = null }) {
  const eventType = status === 'completed' ? 'withdrawal.confirmed'
    : status === 'failed' ? 'withdrawal.failed' : 'transaction.under_review';
  const hash = createHash('sha256').update(JSON.stringify([String(tenantId), network, idempotencyKey, status, workflowStage, signature])).digest('hex').slice(0, 32);
  const eventId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20)}`;
  return emitEvent(db, { eventId, eventType, tenantId, network, walletPublicKey, returnMinimal: true,
    payload: withdrawalProgress({ idempotencyKey, status, workflowStage, signature,
      amountLamports: String(amountLamports), code, confirmationStatus, eventType, tenantId: String(tenantId), network }) });
}
