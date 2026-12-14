import { createTenantScopedDatabase } from '../../infrastructure/security/tenant-context.js';
import { hashTenantWithdrawalRequest } from './tenant-withdrawal-policy.service.js';

/** Durable, pre-signer queue. Never retries a signed or ambiguous operation.
 * Discovery uses the control connection; all execution uses the original
 * credential's signed tenant facade and the normal policy/signing pipeline.
 */
export function createAuthorityWithdrawalContinuation({
  db, tenantPool, contextSigner, createTenantServices, network, batchSize = 100, log = () => {}
}) {
  if (!db?.query || !tenantPool?.connect || !contextSigner?.create || typeof createTenantServices !== 'function') {
    throw new TypeError('Control discovery and signed tenant execution dependencies are required');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new TypeError('Invalid continuation batch size');
  let afterId = '0';
  return Object.freeze({
    async scan({ assertOwnership = async () => {} } = {}) {
      await assertOwnership();
      const result = await db.query(`SELECT k.id, k.tenant_id, k.tenant_credential_id,
          k.idempotency_key, k.approval_reference, k.request_hash, k.wallet_public_key,
          k.to_public_key, k.amount_lamports, k.network,
          floor(extract(epoch FROM clock_timestamp()))::bigint AS context_issued_at
        FROM api_idempotency_keys k
        JOIN tenant_api_credentials c ON c.id=k.tenant_credential_id AND c.tenant_id=k.tenant_id
        JOIN tenants t ON t.id=k.tenant_id
        JOIN tenant_withdrawal_approvals a ON a.tenant_id=k.tenant_id
          AND a.approval_reference=k.approval_reference AND a.credential_id=k.tenant_credential_id
        WHERE k.id>$1 AND k.network=$2 AND k.operation='withdrawal'
          AND k.status='processing' AND k.workflow_stage='awaiting_authority'
          AND k.transaction_signature IS NULL
          AND c.status='active' AND c.revoked_at IS NULL
          AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp())
          AND c.scopes @> ARRAY['withdrawals:submit']::text[] AND t.status='active'
          AND a.status IN ('approved','consumed') AND a.expires_at>clock_timestamp()
        ORDER BY k.id LIMIT $3`, [afterId, network, batchSize]);
      const summary = { checked: 0, continued: 0, waiting: 0, failed: 0 };
      if (!result.rows.length) { afterId = '0'; return summary; }
      for (const row of result.rows) {
        await assertOwnership();
        try {
          const amount = BigInt(row.amount_lamports);
          if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER) || row.network !== network) throw new Error('Invalid queued amount/network');
          const binding = { fromPublicKey: row.wallet_public_key, toPublicKey: row.to_public_key,
            amountLamports: String(amount), network, approvalReference: row.approval_reference };
          if (hashTenantWithdrawalRequest(binding) !== String(row.request_hash).trim()) throw new Error('Queued request binding mismatch');
          const assertExecution = async () => {
            await assertOwnership();
            const active = await db.query(`SELECT 1 FROM tenant_api_credentials c JOIN tenants t ON t.id=c.tenant_id
              WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND c.revoked_at IS NULL
                AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AND t.status='active'
                AND c.scopes @> ARRAY['withdrawals:submit']::text[]`, [row.tenant_id, row.tenant_credential_id]);
            if (active.rowCount !== 1) {
              const error = new Error('Original withdrawal credential is no longer authorized');
              error.code = 'WITHDRAWAL_CREDENTIAL_REVOKED';
              throw error;
            }
          };
          await assertExecution();
          const context = contextSigner.create({ tenantId: row.tenant_id, credentialId: row.tenant_credential_id,
            issuedAt: row.context_issued_at });
          const scoped = createTenantScopedDatabase(tenantPool, context);
          const services = createTenantServices(scoped);
          if (services?.deps?.db !== scoped) throw new Error('Continuation must use the signed tenant database');
          // No INSERT is permitted in resumeOnly mode. The existing-row CAS
          // elects exactly one sender even if a legacy client races this worker.
          const outcome = await services.tenantWithdrawals.submit({
            tenantId: String(row.tenant_id), credentialId: String(row.tenant_credential_id),
            idempotencyKey: row.idempotency_key, fromPublicKey: row.wallet_public_key,
            toPublicKey: row.to_public_key, approvalReference: row.approval_reference,
            amountSol: `${amount / 1_000_000_000n}.${String(amount % 1_000_000_000n).padStart(9, '0')}`
          }, { resumeOnly: true, assertOwnership: assertExecution });
          if (outcome.workflowStage === 'awaiting_authority') summary.waiting++;
          else summary.continued++;
        } catch (error) {
          if (error.code === 'WORKER_LOCK_LOST') throw error;
          // A timeout after signer invocation stays reconciliation_required;
          // this queue will no longer select it. Never manufacture a retry.
          summary.failed++;
          log('withdrawal.authority_continuation_stopped', { tenantId: String(row.tenant_id),
            idempotencyKey: row.idempotency_key, code: error.code ?? 'CONTINUATION_ERROR' });
        }
        summary.checked++;
        afterId = String(row.id);
      }
      if (result.rows.length < batchSize) afterId = '0';
      return summary;
    }
  });
}
