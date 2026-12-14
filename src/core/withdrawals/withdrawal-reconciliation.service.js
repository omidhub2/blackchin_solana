import { notifyWithdrawal } from './withdrawal-progress.js';
import { createHash } from 'node:crypto';
/**
 * Reconciles ambiguous native SOL withdrawals against finalized Solana evidence.
 *
 * Unknown or merely confirmed signatures retain their reservation. An absent
 * signature can be closed only with independent, finalized expiry evidence.
 * Remote pre-signer stages use conditional updates to fence late preparation;
 * ambiguous signer invocations recover the cached result without signing again.
 */
import { resolveWallet } from '../../infrastructure/security/wallet-signer.js';
import { findAccountByPublicKeyForTenant, findHdWalletByIdForTenant } from '../../infrastructure/database/tenant-wallet.repository.js';
import {
  findTransactionBySignature,
  insertBlockchainTransaction,
  updateTransactionStatus,
  findTransactionBySignatureForTenant,
  updateTransactionStatusForTenant
} from '../../infrastructure/database/blockchain-transaction.repository.js';
import * as repository from '../../infrastructure/database/withdrawal-reconciliation.repository.js';

const DEFAULT_BATCH_SIZE = 100;

function extractSingleNativeTransfer(parsed, walletPublicKey) {
  const message = parsed?.transaction?.message;
  const instructions = message?.instructions;
  const accountKeys = message?.accountKeys ?? [];

  if (!Array.isArray(instructions) || instructions.length !== 1) return null;

  const feePayer = accountKeys[0]?.pubkey?.toBase58?.()
    ?? accountKeys[0]?.pubkey
    ?? accountKeys[0]?.toBase58?.()
    ?? accountKeys[0];

  if (feePayer !== walletPublicKey) return null;

  const instruction = instructions[0];
  const info = instruction?.parsed?.info;

  if (
    instruction?.program !== 'system' ||
    instruction?.parsed?.type !== 'transfer' ||
    !info ||
    info.source !== walletPublicKey ||
    typeof info.destination !== 'string' ||
    !Number.isSafeInteger(info.lamports) ||
    info.lamports <= 0
  ) return null;

  return {
    from: info.source,
    to: info.destination,
    amountLamports: String(info.lamports)
  };
}

function toRpcError(error) {
  const mapped = new Error('Unable to reconcile withdrawal with Solana RPC');
  mapped.code = error?.code ?? 'RPC_ERROR';
  mapped.cause = error;
  return mapped;
}

export function createWithdrawalReconciliationService({
  db,
  rpc,
  network,
  batchSize = DEFAULT_BATCH_SIZE,
  remoteWalletCustody = null,
  resolveExpiredSigned = null,
  log = () => {}
}) {
  if (!db || !rpc || typeof rpc.getSignatureStatuses !== 'function' ||
      typeof rpc.getParsedTransaction !== 'function') {
    throw new TypeError('Database and Solana signature/transaction RPC methods are required');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new TypeError('batchSize must be between 1 and 1000');
  }

  let assertCurrentOwnership = async () => {};

  const metrics = {
    runs: 0, checked: 0, finalizedSuccess: 0, finalizedFailure: 0,
    pending: 0, unknown: 0, underReview: 0, safePrebroadcastFailed: 0,
    expiredSignedFailed: 0, rpcErrors: 0, lastRunAt: null, lastError: null
  };

  async function persistOutcome(candidate, outcome, details, apply) {
    await assertCurrentOwnership();
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await assertCurrentOwnership();
      await repository.recordWithdrawalReconciliationEvent(client, {
        tenantId: candidate.tenant_id ?? null,
        idempotencyKey: candidate.idempotency_key,
        network,
        signature: candidate.transaction_signature,
        outcome,
        details
      });
      // Signed failures require this matching immutable evidence. Both the
      // evidence and state/ledger changes roll back if any subsequent step fails.
      if (apply) await apply(client);
      if (['finalized_success', 'finalized_failure', 'safe_prebroadcast_failed'].includes(outcome)) {
        await notifyWithdrawal(client, { tenantId: candidate.tenant_id ?? null, network,
          walletPublicKey: candidate.wallet_public_key, idempotencyKey: candidate.idempotency_key,
          signature: candidate.transaction_signature, amountLamports: candidate.amount_lamports,
          status: outcome === 'finalized_success' ? 'completed' : 'failed',
          confirmationStatus: details.confirmationStatus ?? null,
          code: details.code ?? (outcome === 'finalized_failure' ? 'NETWORK_TRANSACTION_FAILED' : null) });
      } else if ((candidate.transaction_signature || outcome === 'under_review') &&
          Date.now() - new Date(candidate.updated_at ?? candidate.created_at).getTime() >= 30_000) {
        await notifyWithdrawal(client, { tenantId: candidate.tenant_id ?? null, network,
          walletPublicKey: candidate.wallet_public_key, idempotencyKey: candidate.idempotency_key,
          signature: candidate.transaction_signature, amountLamports: candidate.amount_lamports,
          status: 'processing', workflowStage: 'reconciliation_required',
          code: 'NETWORK_OUTCOME_PENDING', confirmationStatus: details.confirmationStatus ?? null });
      }
      await repository.advanceWithdrawalReconciliationCursor(client, network, candidate.id);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function reconcileCandidate(candidate) {
    let signature = candidate.transaction_signature;
    if (candidate.workflow_stage === 'awaiting_authority' && !signature) {
      // This phase is written only after a proven pre-signer pending response.
      // CAS against it prevents racing a client that has claimed a resume.
      await persistOutcome(candidate, 'safe_prebroadcast_failed', { reason: 'Authority review expired or tenant approval was revoked', code: 'AUTHORITY_REVIEW_EXPIRED' }, async client => {
        const updated = await client.query(`UPDATE api_idempotency_keys SET status='failed',
          workflow_stage='authority_review_expired',last_error_code='AUTHORITY_REVIEW_EXPIRED',updated_at=now()
          WHERE id=$1 AND status='processing' AND workflow_stage='awaiting_authority' AND transaction_signature IS NULL
            AND NOT EXISTS (SELECT 1 FROM tenant_withdrawal_approvals a
              WHERE a.tenant_id=api_idempotency_keys.tenant_id
                AND a.approval_reference=api_idempotency_keys.approval_reference
                AND a.status IN ('approved','consumed') AND a.expires_at>clock_timestamp())`, [candidate.id]);
        if (updated.rowCount !== 1) throw new Error('Pending authority review changed; retry reconciliation');
      });
      metrics.safePrebroadcastFailed += 1;
      return 'safe_prebroadcast_failed';
    }

    if (!signature && remoteWalletCustody && ['reserved','authorizing'].includes(candidate.workflow_stage)) {
      // Remote signing persists `signing` before Rust invocation. Failing this
      // exact pre-signer stage fences any late preparation callback as well.
      await persistOutcome(candidate,'safe_prebroadcast_failed',{
        reason:'Preparation did not reach the persisted remote-signer boundary',code:'PRE_SIGNER_PREPARATION_EXPIRED'
      },async client=>{
        const result=await client.query(`UPDATE api_idempotency_keys SET status='failed',workflow_stage='preparation_failed',
          last_error_code='PRE_SIGNER_PREPARATION_EXPIRED',updated_at=now()
          WHERE id=$1 AND tenant_id IS NOT DISTINCT FROM $2 AND status='processing'
            AND transaction_signature IS NULL AND workflow_stage=$3`,[candidate.id,candidate.tenant_id??null,candidate.workflow_stage]);
        if(result.rowCount!==1)throw new Error('Pre-signer stage changed; keep reservation');
      });
      metrics.safePrebroadcastFailed++;return 'safe_prebroadcast_failed';
    }

    if (!signature && remoteWalletCustody && candidate.signing_context) {
      const context = candidate.signing_context;
      const approvalReference = 'withdrawal-recovery:' + createHash('sha256')
        .update(`${candidate.tenant_id}:${candidate.idempotency_key}`).digest('hex');
      try {
        if (String(context.tenantId) !== String(candidate.tenant_id) || context.intentId !== candidate.idempotency_key ||
            context.publicKey !== candidate.wallet_public_key || context.toPublicKey !== candidate.to_public_key ||
            String(context.lamports) !== String(candidate.amount_lamports) || context.network !== network) throw new Error('Recovery context mismatch');
        // Independent Authority must approve this exact lookup. It cannot sign anew.
        const result = await remoteWalletCustody.execute({ ...context, operation: 'lookup-intent', approvalReference });
        let number = BigInt('0x' + result.signature.toString('hex'));
        const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
        let encoded = '';
        while (number > 0n) { encoded = alphabet[Number(number % 58n)] + encoded; number /= 58n; }
        for (const byte of result.signature) { if (byte !== 0) break; encoded = '1' + encoded; }
        const updated = await db.query(`UPDATE api_idempotency_keys SET transaction_signature=$3,workflow_stage='signed',last_error_code=NULL,updated_at=now()
          WHERE id=$1 AND tenant_id=$2 AND status='processing' AND transaction_signature IS NULL`,
        [candidate.id, candidate.tenant_id, encoded]);
        if (updated.rowCount !== 1) throw new Error('Recovery state changed');
        signature = encoded;
      } catch {
        await persistOutcome(candidate, 'under_review', { reason: 'Independent remote intent recovery approval required', approvalReference });
        metrics.underReview += 1;
        return 'under_review';
      }
    }
    if (!signature && (remoteWalletCustody || process.env.WALLET_SIGNING_MODE === 'remote')) {
      await persistOutcome(candidate, 'under_review', {
        reason: 'Remote signer outcome must be recovered with lookup-intent before releasing this reservation'
      });
      metrics.underReview += 1;
      return 'under_review';
    }
    if (!signature) {
      await persistOutcome(candidate, 'safe_prebroadcast_failed', {
        reason: 'No signature was persisted before the signing/broadcast boundary',
        safetyWindowMinutes: 5
      }, async (client) => {
        const result = await client.query(
          `UPDATE api_idempotency_keys
              SET status = 'failed', workflow_stage='failed', updated_at = NOW()
            WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $2
              AND status = 'processing' AND transaction_signature IS NULL`,
          [candidate.id, candidate.tenant_id ?? null]
        );
        if (result.rowCount !== 1) throw new Error('Idempotency row changed during safe pre-broadcast recovery');
      });
      metrics.safePrebroadcastFailed += 1;
      return 'safe_prebroadcast_failed';
    }

    candidate = { ...candidate, transaction_signature: signature };
    let status;
    let parsed;
    try {
      const result = await rpc.getSignatureStatuses([signature]);
      status = result?.value?.[0] ?? null;
      if (status?.confirmationStatus === 'finalized') {
        parsed = await rpc.getParsedTransaction(signature, 'finalized');
      }
    } catch (error) {
      throw toRpcError(error);
    }

    if (!status) {
      if (resolveExpiredSigned) {
        const resolution = await resolveExpiredSigned({ ...candidate, transaction_signature: signature }, assertCurrentOwnership);
        if (resolution.resolved) {
          await assertCurrentOwnership();
          await repository.advanceWithdrawalReconciliationCursor(db, network, candidate.id);
          metrics.expiredSignedFailed += 1;
          return 'expired_signed_failed';
        }
      }
      await persistOutcome(candidate, 'unknown', {
        reason: 'Signature is not currently available from the configured RPC history'
      });
      metrics.unknown += 1;
      return 'unknown';
    }

    if (status.err) {
      if (status.confirmationStatus !== 'finalized') {
        await persistOutcome(candidate, 'pending', {
          confirmationStatus: status.confirmationStatus ?? null,
          transactionError: status.err,
          reason: 'Failure is not finalized; keep the idempotency record processing'
        });
        metrics.pending += 1;
        return 'pending';
      }

      await persistOutcome(candidate, 'finalized_failure', {
        confirmationStatus: 'finalized',
        transactionError: status.err
      }, async (client) => {
        const result = await client.query(
          `UPDATE api_idempotency_keys
              SET status = 'failed', workflow_stage='failed', updated_at = NOW()
            WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $3
              AND status = 'processing' AND transaction_signature = $2`,
          [candidate.id, signature, candidate.tenant_id ?? null]
        );
        if (result.rowCount !== 1) throw new Error('Withdrawal idempotency state changed during finalized failure');
      });
      metrics.finalizedFailure += 1;
      return 'finalized_failure';
    }

    if (status.confirmationStatus !== 'finalized') {
      await persistOutcome(candidate, 'pending', {
        confirmationStatus: status.confirmationStatus ?? null,
        reason: 'Successful execution is not finalized yet'
      });
      metrics.pending += 1;
      return 'pending';
    }

    if (
      !parsed ||
      parsed.meta?.err ||
      !Array.isArray(parsed.transaction?.signatures) ||
      !parsed.transaction.signatures.includes(signature) ||
      (status.slot !== null && status.slot !== undefined &&
        parsed.slot !== null && parsed.slot !== undefined &&
        Number(status.slot) !== Number(parsed.slot))
    ) {
      await persistOutcome(candidate, 'under_review', {
        reason: 'Finalized signature status has no matching successful parsed transaction evidence',
        parsedAvailable: Boolean(parsed),
        parsedError: parsed?.meta?.err ?? null
      });
      metrics.underReview += 1;
      return 'under_review';
    }

    const transfer = extractSingleNativeTransfer(parsed, candidate.wallet_public_key);
    if (
      !transfer ||
      transfer.to !== candidate.to_public_key ||
      transfer.amountLamports !== String(candidate.amount_lamports)
    ) {
      await persistOutcome(candidate, 'under_review', {
        reason: 'Parsed finalized transaction does not match the persisted sender, destination and exact lamport amount'
      });
      metrics.underReview += 1;
      return 'under_review';
    }

    const wallet = candidate.tenant_id == null
      ? await resolveWallet(db, candidate.wallet_public_key)
      : await (async () => {
          const account = await findAccountByPublicKeyForTenant(db, candidate.tenant_id, candidate.wallet_public_key);
          if (!account) return null;
          const parent = await findHdWalletByIdForTenant(db, candidate.tenant_id, account.hdWalletId);
          if (!parent) return null;
          return {
            publicKey: account.publicKey, tenantId: String(candidate.tenant_id),
            walletType: 'hd_child', status: account.status,
            effectiveStatus: account.status === 'active' && parent.status === 'active' ? 'active' : 'inactive',
            network: account.network, hdWalletId: account.hdWalletId, accountIndex: account.accountIndex
          };
        })();
    if (!wallet || (wallet.network && wallet.network !== network)) {
      await persistOutcome(candidate, 'under_review', {
        reason: 'Stored sender wallet could not be resolved on the configured network'
      });
      metrics.underReview += 1;
      return 'under_review';
    }

    const feeLamports = parsed.meta?.fee;
    if (!Number.isSafeInteger(feeLamports) || feeLamports < 0) {
      await persistOutcome(candidate, 'under_review', {
        reason: 'Parsed finalized transaction has an invalid fee'
      });
      metrics.underReview += 1;
      return 'under_review';
    }

    const amountSol = rpc.formatLamports
      ? rpc.formatLamports(transfer.amountLamports)
      : `${transfer.amountLamports}`;
    const feeSol = rpc.formatLamports ? rpc.formatLamports(String(feeLamports)) : String(feeLamports);
    const response = {
      sent: true,
      signature,
      network,
      from: transfer.from,
      to: transfer.to,
      amountLamports: transfer.amountLamports,
      amountSol,
      feeLamports: String(feeLamports),
      feeSol,
      slot: parsed.slot ?? status.slot ?? null,
      confirmationStatus: 'finalized',
      walletType: wallet.walletType,
      hdWalletId: wallet.hdWalletId
    };

    await persistOutcome(candidate, 'finalized_success', {
      confirmationStatus: 'finalized',
      slot: response.slot,
      amountLamports: transfer.amountLamports,
      feeLamports: String(feeLamports),
      destination: transfer.to
    }, async (client) => {
      const existing = candidate.tenant_id == null
        ? await findTransactionBySignature(client, signature, candidate.wallet_public_key, 'withdrawal')
        : await findTransactionBySignatureForTenant(client, candidate.tenant_id, signature, candidate.wallet_public_key, 'withdrawal');
      if (existing) {
        if (
          existing.amountLamports !== transfer.amountLamports ||
          existing.counterparty !== transfer.to ||
          existing.status === 'failed' ||
          existing.status === 'rejected'
        ) {
          throw new Error('Existing withdrawal ledger record conflicts with finalized chain evidence');
        }
        if (existing.status !== 'credited') {
          const updateInput = {
            status: 'credited', commitment: 'finalized',
            slot: parsed.slot ?? status.slot ?? null,
            blockTime: parsed.blockTime ? new Date(parsed.blockTime * 1000) : null,
            clearFailureReason: true, metadata: { reconciliation: 'finalized_success' }
          };
          if (candidate.tenant_id == null) await updateTransactionStatus(client, existing.id, updateInput);
          else await updateTransactionStatusForTenant(client, candidate.tenant_id, existing.id, updateInput);
        }
      } else {
        const inserted = await insertBlockchainTransaction(client, {
          signature,
          direction: 'withdrawal',
          walletPublicKey: candidate.wallet_public_key,
          hdWalletId: wallet.hdWalletId,
          counterparty: transfer.to,
          amountLamports: transfer.amountLamports,
          feeLamports: String(feeLamports),
          network,
          commitment: 'finalized',
          status: 'credited',
          slot: parsed.slot ?? status.slot ?? null,
          blockTime: parsed.blockTime ? new Date(parsed.blockTime * 1000) : null,
          idempotencyKey: candidate.idempotency_key,
          tenantId: candidate.tenant_id ?? null,
          metadata: {
            walletType: wallet.walletType,
            accountIndex: wallet.accountIndex,
            reconciliation: 'finalized_success'
          }
        });
        if (candidate.tenant_id != null && !inserted.created) {
          throw new Error('Withdrawal signature already exists outside this tenant ledger scope');
        }
      }

      const completed = await client.query(
        `UPDATE api_idempotency_keys
            SET status = 'completed', workflow_stage='completed',last_error_code=NULL, response_json = $2::jsonb, updated_at = NOW()
          WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $4
            AND status = 'processing' AND transaction_signature = $3`,
        [candidate.id, JSON.stringify(response), signature, candidate.tenant_id ?? null]
      );
      if (completed.rowCount !== 1) {
        throw new Error('Withdrawal idempotency state changed during finalized success');
      }
    });

    metrics.finalizedSuccess += 1;
    return 'finalized_success';
  }

  return Object.freeze({
    metrics,

    async scan({ network: requestedNetwork = network, assertOwnership = async () => {} } = {}) {
      if (requestedNetwork !== network) {
        const error = new Error('Withdrawal reconciliation network does not match configuration');
        error.code = 'NETWORK_MISMATCH';
        throw error;
      }

      assertCurrentOwnership = assertOwnership;
      await assertCurrentOwnership();
      metrics.runs += 1;
      metrics.lastRunAt = new Date().toISOString();
      const cursor = await repository.ensureWithdrawalReconciliationCursor(db, network);
      const candidates = await repository.listWithdrawalReconciliationCandidates(
        db, network, cursor.lastId, batchSize, { remoteMode: Boolean(remoteWalletCustody) }
      );

      if (candidates.length === 0) {
        await assertCurrentOwnership();
        await repository.completeWithdrawalReconciliationCycle(db, network);
        return {
          network, signatures: 0, checked: 0, recorded: 0,
          duplicates: 0, failed: 0, cycleCompleted: true
        };
      }

      const summary = {
        network, signatures: candidates.length, checked: 0,
        recorded: 0, duplicates: 0, failed: 0, cycleCompleted: false
      };

      for (const candidate of candidates) {
        try {
          await reconcileCandidate(candidate);
          summary.checked += 1;
          metrics.checked += 1;
        } catch (error) {
          summary.failed += 1;
          metrics.rpcErrors += 1;
          metrics.lastError = error.message;
          await assertCurrentOwnership();
          await repository.recordWithdrawalReconciliationEvent(db, {
            tenantId: candidate.tenant_id ?? null,
            idempotencyKey: candidate.idempotency_key,
            network,
            signature: candidate.transaction_signature,
            outcome: 'rpc_error',
            details: { code: error.code ?? 'UNKNOWN' }
          }).catch(() => {});
          await assertCurrentOwnership();
          await repository.markWithdrawalReconciliationError(db, network, error.message);
          log('withdrawal_reconciliation.transaction_failed', {
            idempotencyId: String(candidate.id),
            code: error.code ?? 'UNKNOWN'
          });
          throw error;
        }
      }

      metrics.lastError = null;
      return summary;
    }
  });
}
