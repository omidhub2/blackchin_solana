import { conflict } from '../../core/errors.js';

function advisoryKey(network, publicKey) {
  return `blackchin:wallet-operation:${network}:${publicKey}`;
}

/** Serialize operation reservation decisions for a source wallet across API and sweeper. */
export async function tryLockWalletOperation(client, network, publicKey) {
  const result = await client.query(
    'SELECT pg_try_advisory_xact_lock(hashtext($1)::bigint) AS acquired',
    [advisoryKey(network, publicKey)]
  );
  if (result.rows[0]?.acquired !== true) {
    throw conflict('Another operation is being reserved for this wallet; retry after it completes', 'WALLET_OPERATION_IN_PROGRESS');
  }
}

export async function assertNoActiveSweep(client, network, publicKey) {
  const result = await client.query(
    `SELECT id FROM sweep_jobs
      WHERE network = $1 AND source_public_key = $2
        AND status IN ('planned','awaiting_funding','funding_submitted','ready','submitted','under_review')
      LIMIT 1`,
    [network, publicKey]
  );
  if (result.rowCount > 0) {
    throw conflict('A sweep for this wallet is active or awaiting reconciliation', 'WALLET_OPERATION_IN_PROGRESS');
  }
}

export async function assertNoActiveWithdrawal(client, { tenantId = null, network, publicKey }) {
  const result = await client.query(
    `SELECT id FROM api_idempotency_keys
      WHERE tenant_id IS NOT DISTINCT FROM $1
        AND network = $2 AND wallet_public_key = $3
        AND operation = 'withdrawal' AND status = 'processing'
      LIMIT 1`,
    [tenantId === null ? null : String(tenantId), network, publicKey]
  );
  if (result.rowCount > 0) {
    throw conflict('A withdrawal from this wallet is active or awaiting reconciliation', 'WALLET_OPERATION_IN_PROGRESS');
  }
}
