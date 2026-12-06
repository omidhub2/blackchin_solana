import { conflict } from '../errors.js';
import { allocateAccountIndexesForTenant, insertWalletAccountsForTenant } from '../../infrastructure/database/tenant-wallet.repository.js';
import { emitEvent } from '../../infrastructure/database/webhook-outbox.repository.js';

export async function createRemoteAccounts({ db, custody, tenantId, hdWalletId, count }) {
  const client = await db.connect();
  let operation;
  try {
    await client.query('BEGIN');
    const root = await client.query("SELECT id,status,network,derivation_scheme FROM hd_wallets WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, hdWalletId]);
    if (root.rows[0]?.status !== 'active') throw conflict('Root is not active', 'HD_WALLET_NOT_ACTIVE');
    const pending = await client.query("SELECT id,request FROM custody_operations WHERE tenant_id=$1 AND hd_wallet_id=$2 AND target='accounts' AND status='pending' FOR UPDATE", [tenantId, hdWalletId]);
    operation = pending.rows[0];
    if (operation && operation.request.count !== count) throw conflict('Resume the pending account batch with the same count', 'CUSTODY_OPERATION_PENDING');
    if (!operation) {
      const allocation = await allocateAccountIndexesForTenant(client, tenantId, hdWalletId, count);
      const request = { count, indexes: allocation.indexes, network: root.rows[0].network, scheme: root.rows[0].derivation_scheme, nextAccountIndex: allocation.hdWallet.nextAccountIndex };
      const inserted = await client.query("INSERT INTO custody_operations(tenant_id,hd_wallet_id,target,operation,request) VALUES($1,$2,'accounts','accounts',$3::jsonb) RETURNING id", [tenantId, hdWalletId, JSON.stringify(request)]);
      operation = { ...inserted.rows[0], request };
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); }
  const derived = [];
  for (const accountIndex of operation.request.indexes) {
    const result = await custody.execute({ operation: 'derive', tenantId: String(tenantId), hdWalletId: String(hdWalletId),
      network: operation.request.network, accountIndex, approvalReference: `hd-wallet-derive:${tenantId}:${hdWalletId}:${accountIndex}` });
    derived.push({ publicKey: result.publicKey, accountIndex, derivationPath: `m/44'/501'/${accountIndex}'/0'` });
  }
  const completion = await db.connect();
  try {
    await completion.query('BEGIN');
    const state = await completion.query('SELECT status,result FROM custody_operations WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [operation.id, tenantId]);
    if (state.rows[0]?.status === 'completed') { await completion.query('COMMIT'); return state.rows[0].result; }
    const root = await completion.query('SELECT status FROM hd_wallets WHERE tenant_id=$1 AND id=$2 FOR SHARE', [tenantId, hdWalletId]);
    if (root.rows[0]?.status !== 'active') throw conflict('Root is not active', 'HD_WALLET_NOT_ACTIVE');
    const accounts = await insertWalletAccountsForTenant(completion, tenantId, derived.map(account => ({ ...account,
      hdWalletId, network: operation.request.network, scheme: operation.request.scheme })));
    for (const account of accounts) await emitEvent(completion, { eventType: 'wallet.child.created', tenantId,
      network: operation.request.network, walletPublicKey: account.publicKey, hdWalletId,
      payload: { accountId: account.id, publicKey: account.publicKey, accountIndex: account.accountIndex } });
    const result = { hdWalletId: String(hdWalletId), accounts, nextAccountIndex: operation.request.nextAccountIndex };
    await completion.query("UPDATE custody_operations SET status='completed',result=$2::jsonb,updated_at=now() WHERE id=$1", [operation.id, JSON.stringify(result)]);
    await completion.query('COMMIT');
    return result;
  } catch (error) { await completion.query('ROLLBACK').catch(() => {}); throw error; }
  finally { completion.release(); }
}
