import { resolveExpiredSignedWithdrawal } from './expired-signed-withdrawal.js';

export async function readExpiryRpc(endpoint, method, params) {
  try {
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (result.error || !Object.hasOwn(result, 'result')) throw new Error();
    return result.result;
  } catch { throw new Error('RPC_CHECK_FAILED'); }
}

export function createAutomaticExpiryService({ db, endpoints, rpc = readExpiryRpc, now = () => Date.now() }) {
  return async (candidate, assertOwnership) => {
    if (!candidate.tenant_id || !candidate.transaction_signature || !candidate.signing_context) {
      return { resolved: false, reason: 'SIGNING_EVIDENCE_UNAVAILABLE' };
    }
    try {
      const result = await resolveExpiredSignedWithdrawal({ db, tenantId: String(candidate.tenant_id),
        idempotencyKey: candidate.idempotency_key, endpoints, rpc, now, apply: true,
        allowLiveApproval: true, assertOwnership });
      return { resolved: result.applied === true || result.alreadyResolved === true, reason: 'SIGNED_TRANSACTION_EXPIRED_NOT_FOUND' };
    } catch (error) {
      if (error.code === 'WORKER_LOCK_LOST') throw error;
      // Incomplete evidence always retains the reservation. Do not retry a
      // transfer, replace its signature or treat RPC downtime as failure.
      const reason = /^[A-Z][A-Z0-9_]+$/.test(error.message ?? '') ? error.message : 'EXPIRY_CHECK_UNAVAILABLE';
      return { resolved: false, reason };
    }
  };
}
