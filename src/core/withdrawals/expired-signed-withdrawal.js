import { createHash } from 'node:crypto';
import { Transaction, SystemInstruction } from '@solana/web3.js';
import { CUSTODY_GENESIS } from '../../infrastructure/security/custody-network.js';
import { tryLockWalletOperation } from '../../infrastructure/database/wallet-operation.repository.js';
import { recordWithdrawalReconciliationEvent } from '../../infrastructure/database/withdrawal-reconciliation.repository.js';
import { recordOperationalEvent } from '../../infrastructure/database/operational-event.repository.js';
import { emitEvent } from '../../infrastructure/database/webhook-outbox.repository.js';

export const EXPIRY_RESOLUTION_CODE = 'SIGNED_TRANSACTION_EXPIRED_NOT_FOUND';
const MINIMUM_AGE_MS = 30_000;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function verifySavedTransfer(row) {
  const context = row.signing_context;
  if (!context?.message || context.operation !== 'sign' || context.intentId !== row.idempotency_key ||
      String(context.tenantId) !== String(row.tenant_id) || context.network !== row.network) throw new Error('SIGNING_CONTEXT_MISMATCH');
  const message = Buffer.from(context.message, 'base64');
  if (message.length !== 150 || message.toString('base64') !== context.message ||
      createHash('sha256').update(message).digest('hex') !== context.messageSha256) throw new Error('SIGNING_MESSAGE_MISMATCH');
  let value = 0n;
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.transaction_signature ?? '')) throw new Error('SIGNATURE_INVALID');
  for (const digit of row.transaction_signature) value = value * 58n + BigInt(ALPHABET.indexOf(digit));
  const hex = value.toString(16).padStart(128, '0');
  if (hex.length !== 128) throw new Error('SIGNATURE_INVALID');
  const tx = Transaction.from(Buffer.concat([Buffer.from([1]), Buffer.from(hex, 'hex'), message]));
  // Only a single native transfer is eligible. In particular, a durable nonce
  // transaction can never be classified by recent-blockhash expiry here.
  if (!tx.verifySignatures() || tx.instructions.length !== 1 ||
      tx.feePayer?.toBase58() !== row.wallet_public_key) throw new Error('SIGNATURE_INVALID');
  const transfer = SystemInstruction.decodeTransfer(tx.instructions[0]);
  if (transfer.fromPubkey.toBase58() !== row.wallet_public_key || transfer.toPubkey.toBase58() !== row.to_public_key ||
      String(transfer.lamports) !== String(row.amount_lamports)) throw new Error('TRANSFER_BINDING_MISMATCH');
  return { blockhash: tx.recentBlockhash, messageSha256: context.messageSha256 };
}

/** Operator-only resolution of an old signed transfer absent from two archives.
 * Does not sign or broadcast; signature, context, quota and history are retained.
 * No plain "missing signature" timeout is sufficient to release a reservation.
 */
export async function inspectExpiredSignedWithdrawal({ row, endpoints, rpc, now = () => Date.now() }) {
  if (row.network !== 'mainnet-beta' || row.operation !== 'withdrawal' || row.status !== 'processing' ||
      !['signed', 'submitted', 'reconciliation_required'].includes(row.workflow_stage)) throw new Error('WITHDRAWAL_NOT_ELIGIBLE');
  const created = Math.max(new Date(row.created_at).getTime(), new Date(row.updated_at ?? row.created_at).getTime());
  if (!Number.isFinite(created) || now() - created < MINIMUM_AGE_MS) throw new Error('WITHDRAWAL_TOO_RECENT');
  if (!Array.isArray(endpoints) || endpoints.length !== 2) throw new Error('TWO_INDEPENDENT_ARCHIVES_REQUIRED');
  const urls = endpoints.map(value => new URL(value));
  if (urls.some(url => url.protocol !== 'https:' || url.username || url.password) ||
      urls[0].hostname === urls[1].hostname) throw new Error('TWO_INDEPENDENT_ARCHIVES_REQUIRED');
  const saved = verifySavedTransfer(row);
  const snapshots = [];
  for (const [index, endpoint] of endpoints.entries()) {
    if (await rpc(endpoint, 'getGenesisHash', []) !== CUSTODY_GENESIS[row.network]) throw new Error('RPC_NETWORK_MISMATCH');
    const [validity, statuses, confirmed, finalized, firstBlock] = await Promise.all([
      rpc(endpoint, 'isBlockhashValid', [saved.blockhash, { commitment: 'finalized' }]),
      rpc(endpoint, 'getSignatureStatuses', [[row.transaction_signature], { searchTransactionHistory: true }]),
      rpc(endpoint, 'getTransaction', [row.transaction_signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]),
      rpc(endpoint, 'getTransaction', [row.transaction_signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }]),
      rpc(endpoint, 'getFirstAvailableBlock', [])
    ]);
    if (validity?.value !== false || !Number.isSafeInteger(validity.context?.slot)) throw new Error('BLOCKHASH_NOT_PROVEN_EXPIRED');
    if (!Array.isArray(statuses?.value) || statuses.value.length !== 1 || statuses.value[0] !== null ||
        confirmed !== null || finalized !== null) throw new Error('CHAIN_EVIDENCE_PRESENT_OR_INCOMPLETE');
    if (firstBlock !== 0) throw new Error('ARCHIVE_HISTORY_INCOMPLETE');
    const slot = await rpc(endpoint, 'getSlot', [{ commitment: 'finalized', minContextSlot: validity.context.slot }]);
    if (!Number.isSafeInteger(slot) || slot < validity.context.slot) throw new Error('RPC_FINALITY_STALE');
    const blockTime = await rpc(endpoint, 'getBlockTime', [slot]);
    if (!Number.isSafeInteger(blockTime) || blockTime * 1000 < created + MINIMUM_AGE_MS ||
        blockTime * 1000 > now() + 60_000) throw new Error('RPC_FINALITY_STALE');
    snapshots.push({ source: index === 0 ? 'configured_rpc' : 'independent_archive',
      endpointOriginSha256: createHash('sha256').update(urls[index].origin).digest('hex'),
      canonicalMainnet: true, blockhashValid: false, signatureStatus: null,
      confirmedTransactionFound: false, finalizedTransactionFound: false,
      firstAvailableBlock: firstBlock, finalizedSlot: slot, finalizedBlockTime: blockTime });
  }
  return { resolution: 'expired_signed_transaction_not_found', checkedAt: new Date(now()).toISOString(),
    originalBlockhash: saved.blockhash, messageSha256: saved.messageSha256, signedStateAt: new Date(created).toISOString(),
    signature: row.transaction_signature, snapshots };
}

export async function resolveExpiredSignedWithdrawal({
  db, tenantId, idempotencyKey, endpoints, rpc, apply = false, now = () => Date.now(),
  lockWallet = tryLockWalletOperation, assertOwnership = async () => {}, allowLiveApproval = false
}) {
  if (!/^[1-9][0-9]*$/.test(String(tenantId)) || !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) throw new Error('INVALID_TARGET');
  await assertOwnership();
  const client = await db.connect();
  try {
    await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
    await client.query("SET LOCAL lock_timeout='5s'");
    const read = () => client.query(`SELECT id,tenant_id,idempotency_key,approval_reference,status,operation,workflow_stage,
      last_error_code,network,wallet_public_key,to_public_key,amount_lamports,transaction_signature,signing_context,created_at,updated_at
      FROM api_idempotency_keys WHERE tenant_id=$1 AND idempotency_key=$2 AND operation='withdrawal'`, [String(tenantId), idempotencyKey]);
    const first = (await read()).rows[0];
    if (!first) throw new Error('WITHDRAWAL_NOT_FOUND');
    if (first.status === 'failed' && first.last_error_code === EXPIRY_RESOLUTION_CODE) {
      await client.query('COMMIT'); return { alreadyResolved: true, idempotencyKey };
    }
    let row = first;
    if (apply) {
      await lockWallet(client, first.network, first.wallet_public_key);
      const locked = await client.query(`SELECT id FROM api_idempotency_keys
        WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [first.id, String(tenantId)]);
      if (locked.rowCount !== 1) throw new Error('WITHDRAWAL_CHANGED');
      row = (await read()).rows[0];
    }
    const approvals = await client.query(`SELECT 1 FROM tenant_withdrawal_approvals
      WHERE tenant_id=$1 AND approval_reference=$2 AND expires_at>clock_timestamp()`, [String(tenantId), row.approval_reference]);
    if (!allowLiveApproval && approvals.rowCount !== 0) throw new Error('ORIGINAL_APPROVAL_NOT_EXPIRED');
    const ledger = await client.query('SELECT 1 FROM blockchain_transactions WHERE signature=$1 LIMIT 1', [row.transaction_signature]);
    if (ledger.rowCount !== 0) throw new Error('EXISTING_LEDGER_EVIDENCE');
    const evidence = await inspectExpiredSignedWithdrawal({ row, endpoints, rpc, now });
    await assertOwnership();
    if (apply) {
      // "unknown" accurately describes the absent chain result; details record
      // the proven expiry and terminal application resolution, not a fictitious
      // finalized on-chain failure. Existing event constraints need no migration.
      await recordWithdrawalReconciliationEvent(client, { tenantId, idempotencyKey, network: row.network,
        signature: row.transaction_signature, outcome: 'unknown', details: { ...evidence, resolvedStatus: 'failed', code: EXPIRY_RESOLUTION_CODE } });
      const updated = await client.query(`UPDATE api_idempotency_keys SET status='failed',workflow_stage='failed',
        last_error_code=$3,updated_at=clock_timestamp()
        WHERE id=$1 AND tenant_id=$2 AND status='processing' AND transaction_signature=$4
          AND workflow_stage IN ('signed','submitted','reconciliation_required') RETURNING id`,
      [row.id, String(tenantId), EXPIRY_RESOLUTION_CODE, row.transaction_signature]);
      if (updated.rowCount !== 1) throw new Error('WITHDRAWAL_CHANGED');
      const payload = { idempotencyKey, signature: row.transaction_signature,
        amountLamports: String(row.amount_lamports), status: 'failed', terminal: true, reservationReleased: true,
        code: EXPIRY_RESOLUTION_CODE, resolution: evidence.resolution };
      await recordOperationalEvent(client, { eventType: 'withdrawal.failed', tenantId, network: row.network,
        walletPublicKey: row.wallet_public_key, payload, returnMinimal: true });
      await emitEvent(client, { eventType: 'withdrawal.failed', tenantId, network: row.network,
        walletPublicKey: row.wallet_public_key, payload, returnMinimal: true });
    }
    await client.query('COMMIT');
    return { idempotencyKey, applied: apply, status: apply ? 'failed' : row.status, evidence };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {}); throw error;
  } finally { client.release(); }
}
