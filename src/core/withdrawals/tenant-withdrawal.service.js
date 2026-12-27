import {assertHdDestination} from '../wallets/child-destination.js';
import { notifyWithdrawal, withdrawalProgress } from './withdrawal-progress.js';
import { assertRecipientFunding } from './recipient-funding.js';
import { PreSignerFailure } from '../../infrastructure/security/remote-wallet-signer.js';
/**
 * Tenant-isolated native SOL withdrawals for HD child wallets.
 * Tenant ownership is enforced on wallet lookup, signing, idempotency and ledger writes.
 */
import { badRequest, conflict, notFound, serviceUnavailable } from '../errors.js';
import {
  findAccountAtIndexForTenant,
  findAccountByPublicKeyForTenant,
  findHdWalletByIdForTenant
} from '../../infrastructure/database/tenant-wallet.repository.js';
import { withTenantSigningKey } from '../../infrastructure/security/wallet-signer.js';
import {
  findTransactionBySignatureForTenant,
  insertBlockchainTransaction
} from '../../infrastructure/database/blockchain-transaction.repository.js';
import { emitEvent, emitEventSafe } from '../../infrastructure/database/webhook-outbox.repository.js';
import { recordOperationalEventSafe } from '../../infrastructure/database/operational-event.repository.js';
import { hashTenantWithdrawalRequest } from './tenant-withdrawal-policy.service.js';
import { assertNoActiveSweep, tryLockWalletOperation } from '../../infrastructure/database/wallet-operation.repository.js';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

function assertTenantId(value) {
  if ((typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') ||
      !/^[1-9][0-9]*$/.test(String(value))) {
    throw new TypeError('tenantId must be a positive integer');
  }
  return String(value);
}

function parseAmountLamports(amountSol) {
  if (typeof amountSol !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(amountSol)) {
    throw badRequest('amountSol must be a positive decimal string with at most 9 decimal places', 'INVALID_AMOUNT');
  }
  const [whole, fraction = ''] = amountSol.split('.');
  const value = BigInt(whole) * 1_000_000_000n + BigInt((fraction + '000000000').slice(0, 9));
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw badRequest('amountSol is outside the supported transfer range', 'INVALID_AMOUNT');
  }
  return value.toString();
}

function mapWithdrawalRecord(row) {
  return {
    idempotencyKey: row.idempotency_key, status: row.status, network: row.network,
    fromPublicKey: row.wallet_public_key, toPublicKey: row.to_public_key,
    amountLamports: row.amount_lamports === null ? null : String(row.amount_lamports),
    signature: row.transaction_signature, approvalReference: row.approval_reference,
    workflowStage: row.workflow_stage ?? row.status, lastErrorCode: row.last_error_code ?? null,
    workflowHistory: row.workflow_history ?? [],
    response: row.response_json ?? null, createdAt: row.created_at, updatedAt: row.updated_at
  };
}
export function createTenantWithdrawalService({
  db, rpc, network, commitment, cipher,
  tenantWithdrawalPolicy = null,
  remoteWalletSigner = null,
  serverManagedWithdrawals = false,
  hotWallets = null,
  log = () => {}
}) {
  if (!db || typeof db.query !== 'function' || typeof db.connect !== 'function') {
    throw new TypeError('A PostgreSQL database pool is required');
  }
  if (!rpc || typeof rpc.estimateTransfer !== 'function' || typeof rpc.sendSolWithSigner !== 'function') {
    throw new TypeError('Solana transfer RPC methods are required');
  }

  async function requireWallet(tenantId, publicKey) {
    const account = await findAccountByPublicKeyForTenant(db, tenantId, publicKey);
    if (!account) {
      throw notFound('HD child wallet was not found for this tenant', 'WALLET_ACCOUNT_NOT_FOUND');
    }
    const parent = await findHdWalletByIdForTenant(db, tenantId, account.hdWalletId);
    if (!parent) {
      throw notFound('HD parent wallet was not found for this tenant', 'HD_WALLET_NOT_FOUND');
    }
    if (account.network !== network || parent.network !== network) {
      throw conflict('Wallet network does not match the configured Solana network', 'NETWORK_MISMATCH');
    }
    if (account.status !== 'active' || parent.status !== 'active') {
      throw conflict('Both the child wallet and its parent HD wallet must be active', 'WALLET_NOT_ACTIVE');
    }
    return {
      publicKey: account.publicKey,
      walletType: 'hd_child',
      hdWalletId: account.hdWalletId,
      accountIndex: account.accountIndex,
      network: account.network
    };
  }

  async function destinationRule(tenantId, wallet, to) {
    if (Number(wallet.accountIndex) === 0) return;
    const zero = await findAccountAtIndexForTenant(db, tenantId, wallet.hdWalletId, 0);
    assertHdDestination({index:wallet.accountIndex,to,childZero:zero?.status==='active'&&zero.network===network?zero.publicKey:null,error:(message,code)=>conflict(message,code)});
  }

  async function reserve({ tenantId, credentialId, approvalReference, idempotencyKey, requestHash, walletPublicKey, toPublicKey, amountLamports, resumeOnly = false }) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await tryLockWalletOperation(client, network, walletPublicKey);
      const inserted = resumeOnly ? { rowCount: 0, rows: [] } : await client.query(
        `INSERT INTO api_idempotency_keys
           (tenant_id, tenant_credential_id, approval_reference, idempotency_key,
            request_hash, status, wallet_public_key, operation, network, to_public_key, amount_lamports)
         VALUES ($1, $2, $3, $4, $5, 'processing', $6, 'withdrawal', $7, $8, $9)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [tenantId, credentialId, approvalReference, idempotencyKey, requestHash, walletPublicKey, network, toPublicKey, amountLamports]
      );
      if (inserted.rowCount === 1) {
        await assertNoActiveSweep(client, network, walletPublicKey);
        await client.query('COMMIT');
        return { reserved: true, id: inserted.rows[0].id };
      }
      const existingResult = await client.query(
        `SELECT id, request_hash, status, response_json, wallet_public_key,
                approval_reference, operation, network, to_public_key, amount_lamports, workflow_stage, tenant_credential_id, transaction_signature
           FROM api_idempotency_keys
          WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [tenantId, idempotencyKey]
      );
      const existing = existingResult.rows[0];
      if (!existing) throw conflict('Tenant idempotency reservation could not be read', 'IDEMPOTENCY_ERROR');
      if (existing.request_hash !== requestHash || existing.approval_reference !== approvalReference || existing.operation !== 'withdrawal' ||
          existing.wallet_public_key !== walletPublicKey || existing.network !== network ||
          existing.to_public_key !== toPublicKey || String(existing.amount_lamports) !== amountLamports) {
        throw conflict('Idempotency-Key was already used for a different tenant withdrawal', 'IDEMPOTENCY_KEY_REUSED');
      }
      if (existing.status === 'processing' && existing.workflow_stage === 'awaiting_authority'
          && !existing.transaction_signature && String(existing.tenant_credential_id) === credentialId) {
        const claimed = await client.query(`UPDATE api_idempotency_keys SET workflow_stage='reserved',updated_at=now()
          WHERE id=$1 AND workflow_stage='awaiting_authority' AND status='processing'
            AND transaction_signature IS NULL RETURNING id`, [existing.id]);
        if (claimed.rowCount !== 1) throw conflict('Withdrawal is already being resumed', 'IDEMPOTENCY_IN_PROGRESS');
        await assertNoActiveSweep(client, network, walletPublicKey);
        await client.query('COMMIT');
        return { reserved: true, resumed: true, id: existing.id };
      }
      if (!resumeOnly && existing.status === 'completed') {
        await client.query('COMMIT');
        return { reserved: false, replay: existing.response_json };
      }
      throw conflict(
        existing.status === 'processing'
          ? 'This tenant withdrawal is still processing and must be reconciled before retry'
          : 'This tenant idempotency key belongs to a failed request and cannot be reused',
        'IDEMPOTENCY_IN_PROGRESS'
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505' && error?.constraint === 'uq_withdrawal_one_processing_per_tenant_wallet') {
        throw conflict('Another withdrawal from this tenant wallet is still processing or awaiting reconciliation',
          'WALLET_WITHDRAWAL_IN_PROGRESS');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function failReservation(tenantId, idempotencyKey, stage = 'failed', errorCode = null) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const failed = await client.query(`UPDATE api_idempotency_keys
        SET status = 'failed', workflow_stage = $3, last_error_code = $4, updated_at = NOW()
        WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NULL
        RETURNING network,wallet_public_key,amount_lamports`, [tenantId,idempotencyKey,stage,errorCode]);
      if (failed.rowCount === 1 && failed.rows[0]) {
        const row = failed.rows[0];
        await notifyWithdrawal(client, { tenantId, idempotencyKey, network: row.network,
          walletPublicKey: row.wallet_public_key, amountLamports: row.amount_lamports,
          status: 'failed', workflowStage: stage, code: errorCode });
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async function markReconciliation(tenantId, idempotencyKey, code) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(`UPDATE api_idempotency_keys
        SET workflow_stage='reconciliation_required',last_error_code=$3,updated_at=now()
        WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing'
        RETURNING network,wallet_public_key,amount_lamports,transaction_signature`, [tenantId,idempotencyKey,code]);
      if (result.rowCount === 1 && result.rows[0]) {
        const row=result.rows[0];
        await notifyWithdrawal(client,{tenantId,idempotencyKey,network:row.network,walletPublicKey:row.wallet_public_key,
          amountLamports:row.amount_lamports,signature:row.transaction_signature,status:'processing',
          workflowStage:'reconciliation_required',code});
      }
      await client.query('COMMIT');
    } catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }

  return Object.freeze({
    async list({ tenantId, limit = 20, offset = 0 } = {}) {
      tenantId = assertTenantId(tenantId);
      const result = await db.query(
        `SELECT idempotency_key, status, network, wallet_public_key, to_public_key,
                amount_lamports, transaction_signature, approval_reference, response_json,
                created_at, updated_at, workflow_stage, last_error_code, workflow_history
           FROM api_idempotency_keys
          WHERE tenant_id = $1 AND operation = 'withdrawal'
          ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
        [tenantId, limit, offset]
      );
      return { items: result.rows.map(row => withdrawalProgress(mapWithdrawalRecord(row))), limit, offset };
    },

    async get({ tenantId, idempotencyKey } = {}) {
      tenantId = assertTenantId(tenantId);
      if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        throw badRequest('Invalid withdrawal idempotency key', 'INVALID_IDEMPOTENCY_KEY');
      }
      const result = await db.query(
        `SELECT idempotency_key, status, network, wallet_public_key, to_public_key,
                amount_lamports, transaction_signature, approval_reference, response_json,
                created_at, updated_at, workflow_stage, last_error_code, workflow_history
           FROM api_idempotency_keys
          WHERE tenant_id = $1 AND operation = 'withdrawal' AND idempotency_key = $2
          LIMIT 1`,
        [tenantId, idempotencyKey]
      );
      if (!result.rows[0]) throw notFound('Tenant withdrawal was not found', 'WITHDRAWAL_NOT_FOUND');
      return withdrawalProgress(mapWithdrawalRecord(result.rows[0]));
    },
    async estimate({ tenantId, fromPublicKey, toPublicKey, amountSol }) {
      tenantId = assertTenantId(tenantId);
      const wallet = await requireWallet(tenantId, fromPublicKey);
      await destinationRule(tenantId, wallet, toPublicKey);
      const amountLamports = parseAmountLamports(amountSol);
      const recipientFunding = await assertRecipientFunding({ rpc, network, toPublicKey, amountLamports });
      const estimate = await rpc.estimateTransfer({
        fromPublicKey, toPublicKey, amountSol, senderWalletValidated: true
      });
      return { ...estimate, network, walletType: 'hd_child', recipientFunding };
    },

    async submit(input, { resumeOnly = false, assertOwnership = async () => {} } = {}) {
      const tenantId = assertTenantId(input?.tenantId);
      const credentialId = assertTenantId(input?.credentialId);
      const { idempotencyKey, fromPublicKey, toPublicKey, amountSol, approvalReference } = input ?? {};
      if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        throw badRequest('A valid Idempotency-Key header is required', 'INVALID_IDEMPOTENCY_KEY');
      }
      if (typeof approvalReference !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(approvalReference)) {
        throw badRequest('A valid partner approval reference is required', 'APPROVAL_REFERENCE_REQUIRED');
      }
      if (!tenantWithdrawalPolicy || typeof tenantWithdrawalPolicy.authorize !== 'function') {
        throw serviceUnavailable('Tenant withdrawal policy is not configured; submissions are disabled', 'WITHDRAWAL_POLICY_UNAVAILABLE');
      }

      const wallet = await requireWallet(tenantId, fromPublicKey);
      await destinationRule(tenantId, wallet, toPublicKey);
      const amountLamports = parseAmountLamports(amountSol);

      // A designated hot wallet must be active, signing-enabled and within its
      // single-transfer ceiling before any policy check, reservation or signing.
      if (hotWallets && typeof hotWallets.assertCanSpend === 'function') {
        await hotWallets.assertCanSpend({ tenantId, publicKey: fromPublicKey, amountLamports });
      }

      // Preserve terminal/uncertain idempotency behavior without a fresh RPC
      // check. New requests and explicit pre-signer continuations must pass
      // funding validation before any reservation or Authority queue mutation.
      const prior = await db.query(`SELECT status, workflow_stage, transaction_signature
        FROM api_idempotency_keys WHERE tenant_id=$1 AND idempotency_key=$2 LIMIT 1`, [tenantId, idempotencyKey]);
      const previous = prior.rows[0];
      if (!previous || (previous.status === 'processing' && previous.workflow_stage === 'awaiting_authority'
          && !previous.transaction_signature)) {
        await assertRecipientFunding({ rpc, network, toPublicKey, amountLamports });
      }

      const requestHash = hashTenantWithdrawalRequest({ fromPublicKey, toPublicKey, amountLamports, network, approvalReference });
      const reservation = await reserve({
        tenantId, credentialId, approvalReference, idempotencyKey, requestHash,
        walletPublicKey: fromPublicKey, toPublicKey, amountLamports, resumeOnly
      });
      if (!reservation.reserved) return { ...reservation.replay, replayed: true };

      // Reserve idempotency before consuming the one-time approval. A completed
      // retry can then replay its original response without reusing an approval.
      let authorization;
      try {
        authorization = await tenantWithdrawalPolicy.authorize({
          tenantId, credentialId, approvalReference, wallet,
          fromPublicKey, toPublicKey, amountLamports, network, idempotencyKey,
          requestHash, resume: reservation.resumed === true
        });
      } catch (error) {
        await failReservation(tenantId, idempotencyKey).catch(() => {});
        throw error;
      }
      if (authorization !== true && authorization?.allowed !== true) {
        await failReservation(tenantId, idempotencyKey);
        throw conflict('Tenant withdrawal was denied by the configured policy', 'WITHDRAWAL_NOT_AUTHORIZED');
      }

      await emitEventSafe(db, {
        eventType: 'withdrawal.accepted',
        tenantId,
        network,
        walletPublicKey: fromPublicKey,
        hdWalletId: wallet.hdWalletId,
        payload: {
          idempotencyKey,
          fromPublicKey,
          toPublicKey,
          amountLamports,
          network,
          approvalReference
        }
      }, log);
      await recordOperationalEventSafe(db, {
        eventType: 'withdrawal.accepted',
        tenantId,
        network,
        walletPublicKey: fromPublicKey,
        hdWalletId: wallet.hdWalletId,
        payload: { idempotencyKey, amountLamports, toPublicKey }
      }, log);

      let signaturePersisted = false;
      let remoteSigningStarted = false;
      let sent;
      try {
        const send = (signerOptions) => rpc.sendSolWithSigner({
            fromPublicKey, toPublicKey, amountSol,
            ...signerOptions,
            commitment,
            onSigningStarted: async () => { remoteSigningStarted = true; },
            onSubmitted: async () => {
              await db.query(`UPDATE api_idempotency_keys SET workflow_stage='submitted',updated_at=now()
                WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NOT NULL`,
                [tenantId,idempotencyKey]);
            },
            onSigned: async ({ signature }) => {
              const persisted = await db.query(
                `UPDATE api_idempotency_keys
                    SET transaction_signature = $3, workflow_stage = 'signed', last_error_code = NULL, updated_at = NOW()
                  WHERE tenant_id = $1 AND idempotency_key = $2
                    AND status = 'processing' AND transaction_signature IS NULL
                    AND network = $4`,
                [tenantId, idempotencyKey, signature, network]
              );
              if (persisted.rowCount !== 1) {
                throw new Error('Unable to persist tenant withdrawal signature before broadcast');
              }
              signaturePersisted = true;
            }
          });
        if (remoteWalletSigner) {
          sent = await send({ signMessage: remoteWalletSigner.forWallet({
            tenantId, hdWalletId: wallet.hdWalletId, accountIndex: wallet.accountIndex,
            publicKey: fromPublicKey, network, toPublicKey, amountLamports,
            intentId: idempotencyKey, approvalReference,
            onAuthorized: async () => {
              await assertOwnership();
              const result = await db.query(`UPDATE api_idempotency_keys SET workflow_stage='signing',last_error_code=NULL,updated_at=now()
                WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NULL`,[tenantId,idempotencyKey]);
              if (result.rowCount !== 1) throw new Error('Unable to persist signer invocation boundary');
            },
            onPrepared: async (context) => {
              const stored = await db.query(`UPDATE api_idempotency_keys SET signing_context=$3::jsonb,workflow_stage='authorizing',updated_at=now()
                WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NULL`,
              [tenantId, idempotencyKey, JSON.stringify(context)]);
              if (stored.rowCount !== 1) throw new Error('Signing context could not be persisted');
            }
          }) });
        } else {
          sent = await withTenantSigningKey(db, tenantId, fromPublicKey,
            ({ keypair }) => send({ getKeypair: () => keypair }),
            { cipher, deploymentNetwork: network });
        }
      } catch (error) {
        if (!signaturePersisted && remoteWalletSigner && rpc.supportsPreparationBoundary === true &&
            !remoteSigningStarted && !(error instanceof PreSignerFailure)) {
          error = new PreSignerFailure(error);
        }
        if (!signaturePersisted && error instanceof PreSignerFailure) {
          if (error.code === 'AUTHORITY_APPROVAL_PENDING') {
            await db.query(`UPDATE api_idempotency_keys SET workflow_stage='awaiting_authority',last_error_code=$3,updated_at=now()
              WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NULL`,
              [tenantId, idempotencyKey, error.code]);
            return { idempotencyKey, status: 'processing', workflowStage: 'awaiting_authority',
              approvalReference, network, signature: null, requiresAuthorityApproval: true, serverManaged: serverManagedWithdrawals };
          }
          const stage = error.code === 'AUTHORITY_REJECTED' ? 'authorization_rejected'
            : error.code === 'AUTHORITY_UNAVAILABLE' ? 'authority_unavailable' : 'preparation_failed';
          await failReservation(tenantId, idempotencyKey, stage, error.code);
          // A 409 is explicit and safe to expose; never present a rejected request as queued.
          throw conflict('Withdrawal stopped before signing: ' + error.code, error.code);
        }
        if (!signaturePersisted && !remoteWalletSigner) {
          await failReservation(tenantId, idempotencyKey);
        } else if (!signaturePersisted) {
          await markReconciliation(tenantId,idempotencyKey,'SIGNER_OUTCOME_UNKNOWN');
          // The signer may have committed an intent before the socket failed.
          // Keep the wallet locked until the independently authorized result is recovered.
          error.code = 'WITHDRAWAL_RECONCILIATION_REQUIRED';
          error.statusCode = 503;
        } else {
          await markReconciliation(tenantId,idempotencyKey,'SIGNED_OUTCOME_UNKNOWN');
          error.statusCode = 503;
          error.code = 'WITHDRAWAL_RECONCILIATION_REQUIRED';
          error.message = 'Tenant withdrawal signature was persisted; do not retry with a new idempotency key. Reconciliation is required.';
          await recordOperationalEventSafe(db, {
            eventType: 'withdrawal.reconciliation_required',
            tenantId,
            network,
            walletPublicKey: fromPublicKey,
            hdWalletId: wallet.hdWalletId,
            payload: { idempotencyKey, amountLamports }
          }, log);
        }
        throw error;
      }

      const response = {
        sent: true, signature: sent.signature, network: sent.network,
        from: sent.from, to: sent.to, amountLamports: sent.amountLamports,
        amountSol: sent.amountSol, feeLamports: sent.feeLamports,
        feeSol: sent.feeSol, slot: sent.slot,
        confirmationStatus: sent.confirmationStatus,
        walletType: wallet.walletType, hdWalletId: wallet.hdWalletId
      };

      let client;
      try {
        // Connection acquisition can fail after broadcast just like a SQL
        // statement; keep it inside the reconciliation-required boundary.
        client = await db.connect();
        await client.query('BEGIN');
        const existing = await findTransactionBySignatureForTenant(
          client, tenantId, sent.signature, fromPublicKey, 'withdrawal'
        );
        if (existing && (
          existing.amountLamports !== sent.amountLamports ||
          existing.counterparty !== toPublicKey ||
          existing.network !== network ||
          existing.idempotencyKey !== idempotencyKey ||
          existing.hdWalletId !== (wallet.hdWalletId ?? null) ||
          !['confirmed', 'credited'].includes(existing.status)
        )) {
          throw new Error('Existing tenant withdrawal ledger row conflicts with the confirmed transaction');
        }
        if (!existing) {
          const inserted = await insertBlockchainTransaction(client, {
            signature: sent.signature, direction: 'withdrawal',
            walletPublicKey: fromPublicKey, hdWalletId: wallet.hdWalletId,
            counterparty: toPublicKey, amountLamports: sent.amountLamports,
            feeLamports: sent.feeLamports, network,
            commitment: sent.confirmationStatus ?? commitment,
            status: 'confirmed', slot: sent.slot ?? null,
            idempotencyKey, tenantId,
            metadata: { walletType: wallet.walletType, accountIndex: wallet.accountIndex }
          });
          if (!inserted.created) throw new Error('Withdrawal signature already exists outside this tenant ledger scope');
        }
        const completed = await client.query(
          `UPDATE api_idempotency_keys
              SET status = 'completed', workflow_stage = 'completed', last_error_code = NULL, response_json = $3::jsonb,
                  transaction_signature = $4, updated_at = NOW()
            WHERE tenant_id = $1 AND idempotency_key = $2
              AND status = 'processing' AND transaction_signature = $4`,
          [tenantId, idempotencyKey, JSON.stringify(response), sent.signature]
        );
        if (completed.rowCount !== 1) throw new Error('Tenant withdrawal idempotency state changed before completion');
      await emitEvent(client, {
        eventType: 'withdrawal.broadcast',
        tenantId,
        network,
        walletPublicKey: fromPublicKey,
        hdWalletId: wallet.hdWalletId,
        payload: {
          idempotencyKey,
          signature: response.signature,
          fromPublicKey,
          toPublicKey,
          amountLamports: response.amountLamports,
          network,
          slot: response.slot,
          confirmationStatus: response.confirmationStatus
        }
      });

        await notifyWithdrawal(client, { tenantId, idempotencyKey, network,
          walletPublicKey: fromPublicKey, amountLamports, status: 'completed',
          signature: response.signature, confirmationStatus: response.confirmationStatus });
        await client.query('COMMIT');
      } catch (cause) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        // The chain may already have accepted the transaction. Never surface
        // a normal success or permit a new send while durable completion is
        // ambiguous; reconciliation owns this persisted signature.
        const error = new Error(
          'Tenant withdrawal may have been broadcast, but durable ledger completion failed. Do not retry with a new key; reconciliation must resolve the persisted signature.',
          { cause }
        );
        error.statusCode = 503;
        error.code = 'WITHDRAWAL_RECONCILIATION_REQUIRED';
        error.signature = sent.signature;
        error.idempotencyKey = idempotencyKey;
        log('withdrawal.reconciliation_required', {
          tenantId,
          idempotencyKey,
          signature: sent.signature,
          code: cause.code ?? 'DB_COMMIT_ERROR'
        });
        throw error;
      } finally {
        client?.release();
      }

      await recordOperationalEventSafe(db, {
        eventType: 'withdrawal.broadcast',
        tenantId,
        network,
        walletPublicKey: fromPublicKey,
        hdWalletId: wallet.hdWalletId,
        payload: {
          idempotencyKey,
          signature: response.signature,
          amountLamports: response.amountLamports,
          toPublicKey
        }
      }, log);

      return response;
    }
  });
}
