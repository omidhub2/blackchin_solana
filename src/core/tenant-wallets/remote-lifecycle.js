import { conflict } from '../errors.js';

/** Disable locally before crossing the service boundary. On failure the pending
 * request remains recoverable, and spending stays disabled. Activation becomes
 * visible locally only after the signer acknowledged the exact transition. */
export async function transitionRemoteWallet({ db, custody, tenantId, wallet, account = null, status, approvalReference }) {
  const target = account ? `child:${account.publicKey}` : 'root';
  const request = { status, approvalReference };
  const client = await db.connect();
  let operation;
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM hd_wallets WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, wallet.id]);
    const pending = await client.query(`SELECT id,request FROM custody_operations
      WHERE tenant_id=$1 AND hd_wallet_id=$2 AND target=$3 AND status='pending' FOR UPDATE`, [tenantId, wallet.id, target]);
    operation = pending.rows[0];
    if (operation && operation.request.status !== status) throw conflict('Finish the pending lifecycle transition first', 'CUSTODY_OPERATION_PENDING');
    if (!operation) {
      const inserted = await client.query(`INSERT INTO custody_operations(tenant_id,hd_wallet_id,target,operation,request)
        VALUES($1,$2,$3,'lifecycle',$4::jsonb) RETURNING id`, [tenantId, wallet.id, target, JSON.stringify(request)]);
      operation = inserted.rows[0];
    }
    // A fresh independent approval may recover the same target state. The signer
    // fences stale lifecycle grants with authority-controlled monotonic revisions.
    await client.query('UPDATE custody_operations SET request=$2::jsonb,updated_at=now() WHERE id=$1', [operation.id, JSON.stringify(request)]);
    if (account) await client.query("UPDATE wallet_accounts SET status='disabled',updated_at=now() WHERE tenant_id=$1 AND public_key=$2", [tenantId, account.publicKey]);
    else await client.query("UPDATE hd_wallets SET status='disabled',updated_at=now() WHERE tenant_id=$1 AND id=$2", [tenantId, wallet.id]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); }
  await custody.execute({ operation: account ? 'set-child-status' : 'set-root-status', tenantId: String(tenantId),
    hdWalletId: String(wallet.id), network: wallet.network, accountIndex: account?.accountIndex ?? 0,
    active: status === 'active', approvalReference });
  const completion = await db.connect();
  try {
    await completion.query('BEGIN');
    const locked = await completion.query("SELECT id FROM custody_operations WHERE id=$1 AND tenant_id=$2 AND status='pending' FOR UPDATE", [operation.id, tenantId]);
    if (locked.rowCount === 1) {
      if (account) await completion.query('UPDATE wallet_accounts SET status=$3,updated_at=now() WHERE tenant_id=$1 AND public_key=$2', [tenantId, account.publicKey, status]);
      else await completion.query('UPDATE hd_wallets SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2', [tenantId, wallet.id, status]);
      await completion.query("UPDATE custody_operations SET status='completed',updated_at=now() WHERE id=$1", [operation.id]);
    }
    await completion.query('COMMIT');
  } catch (error) { await completion.query('ROLLBACK').catch(() => {}); throw error; }
  finally { completion.release(); }
}
