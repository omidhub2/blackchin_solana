import {authorizeWalwelTransfer} from '../../src/infrastructure/security/walwel-transfer-proof.js';
import {digest} from '../../src/core/networks/canonical.js';
import {TON,fail} from './domain.mjs';
const network=id=>{if(id!==TON.id)throw fail('TON_MAINNET_REQUIRED');return TON;};
import {issueCapability} from '../tron/security.mjs';

export function createTonAuthority({ db, networkId, privateKey, rpc, business = null, authorizeSetup = null, verifySetup = null, walwelTransferCodec = null, preflight = null, now = () => Date.now() }) {
  const config = network(networkId);
  return {
    async health() {
      const rows = (await db.query('SELECT network_id,chain_id FROM ton_authority_instance')).rows;
      if (rows.length !== 1 || rows[0].network_id !== networkId || rows[0].chain_id !== config.chainId) throw fail('AUTHORITY_DATABASE_MISMATCH');
      return { ready: true, walwelUserMfa:!!walwelTransferCodec };
    },
    async enqueue(context) {
      if (context.networkId !== networkId || context.chainId !== config.chainId || !Number.isSafeInteger(context.expiresAt) ||
          context.expiresAt <= now() || context.expiresAt > now() + 900000) throw fail('AUTHORITY_CONTEXT_REJECTED');
      await db.query(`INSERT INTO ton_authority_requests(network_id,tenant_id,id,context,context_hash,expires_at)
        VALUES($1,$2,$3,$4::jsonb,$5,$6) ON CONFLICT(network_id,tenant_id,id) DO NOTHING`,
      [networkId, context.tenantId, context.id, JSON.stringify(context), digest(context), new Date(context.expiresAt)]);
      const row = (await db.query('SELECT context_hash,status FROM ton_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, context.tenantId, context.id])).rows[0];
      if (row.context_hash !== digest(context)) throw fail('AUTHORITY_CONTEXT_CONFLICT');
      return { status: row.status };
    },
    async list() { return { items: (await db.query('SELECT id,tenant_id,context,status,expires_at,reviewer,created_at FROM ton_authority_requests WHERE network_id=$1 ORDER BY created_at DESC LIMIT 100', [networkId])).rows }; },
    async review({ id, tenantId, action, reviewer, expiresAt }) {
      if (!['approve', 'reject'].includes(action) || typeof reviewer !== 'string' || !reviewer) throw fail('INVALID_REVIEW');
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const row = (await client.query('SELECT * FROM ton_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE', [networkId, tenantId, id])).rows[0];
        if (!row || row.status !== 'pending' || new Date(row.expires_at).getTime() <= now()) throw fail('REVIEW_EXPIRED_OR_DECIDED');
        const deadline = Date.parse(expiresAt);
        if (action === 'approve' && (!Number.isFinite(deadline) || deadline < now() + 30000 || deadline > now() + 900000 || deadline > new Date(row.expires_at).getTime())) throw fail('INVALID_REVIEW_EXPIRY');
        await rpc.verifyNetworkIdentity();
        await client.query('UPDATE ton_authority_requests SET status=$4,reviewer=$5,expires_at=$6 WHERE network_id=$1 AND tenant_id=$2 AND id=$3',
          [networkId, tenantId, id, action === 'approve' ? 'approved' : 'rejected', reviewer, action === 'approve' ? new Date(deadline) : row.expires_at]);
        await client.query('INSERT INTO ton_authority_audit(network_id,tenant_id,request_id,reviewer,action,context_hash) VALUES($1,$2,$3,$4,$5,$6)', [networkId, tenantId, id, reviewer, action, row.context_hash]);
        await client.query('COMMIT');
        return { status: action === 'approve' ? 'approved' : 'rejected' };
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    },
    async grant(context) {
      const walwelTransfer=context.operation==='sign'&&context.requester?.purpose==='walwel';
      if(walwelTransfer)await authorizeWalwelTransfer({db,business,context,codec:walwelTransferCodec,authorize:authorizeSetup,prefix:'ton',now});
      // Automatic authorization is restricted to persisted tenant wallet setup.
      // Transfers and dashboard requests retain independent human approval.
      if (business && authorizeSetup && verifySetup && context.setupProof && ['create','derive'].includes(context.operation) && context.requester?.kind === 'tenant') {
        verifySetup(context);
        if (context.networkId !== networkId || context.chainId !== config.chainId || context.requester.tenantId !== context.tenantId ||
            !Number.isSafeInteger(context.expiresAt) || context.expiresAt <= now() || context.expiresAt > now() + 900000) throw fail('AUTHORITY_CONTEXT_REJECTED');
        const operation = (await business.query('SELECT kind,context_hash,status FROM ton_operations WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId,context.tenantId,context.id])).rows[0];
        if (!operation || operation.kind !== context.operation || operation.context_hash !== digest(context) || !['awaiting_authority','under_review'].includes(operation.status)) throw fail('AUTHORITY_CONTEXT_CONFLICT');
        if (!await authorizeSetup(context)) throw fail('REQUESTER_AUTHORIZATION_REVOKED');
        await rpc.verifyNetworkIdentity();
        const client = await db.connect();
        try {
          await client.query('BEGIN');
          const row = (await client.query('SELECT * FROM ton_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE',[networkId,context.tenantId,context.id])).rows[0];
          if (!row || row.context_hash !== digest(context)) throw fail('AUTHORITY_CONTEXT_CONFLICT');
          if (row.status === 'pending' && new Date(row.expires_at).getTime() > now()) {
            const issuer = 'tenant_credential:' + context.requester.credentialId;
            await client.query("UPDATE ton_authority_requests SET status='approved',reviewer=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,context.tenantId,context.id,issuer]);
            await client.query('INSERT INTO ton_authority_audit(network_id,tenant_id,request_id,reviewer,action,context_hash) VALUES($1,$2,$3,$4,$5,$6)',[networkId,context.tenantId,context.id,issuer,'automatic_wallet_setup',digest(context)]);
          }
          await client.query('COMMIT');
        } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; } finally { client.release(); }
      }
      const row = (await db.query('SELECT context_hash,status,expires_at FROM ton_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, context.tenantId, context.id])).rows[0];
      if (!row || row.context_hash !== digest(context)) throw fail('AUTHORITY_CONTEXT_CONFLICT');
      if(row.status==='rejected')return {status:'rejected',cancellationCapability:issueCapability(privateKey,{...context,operation:'cancel',cancellationReason:'authority_rejected'},now()+60000,now())};
      if (row.status !== 'approved' || new Date(row.expires_at).getTime() <= now()) return { status:'pending' };
      if (!authorizeSetup || !await authorizeSetup(context)) throw fail('REQUESTER_AUTHORIZATION_REVOKED');
      if (context.operation==='sign') {
        if (!business || !preflight) throw fail('TON_PRIVATE_PREFLIGHT_REQUIRED');
        const saved=(await business.query('SELECT signing_context,status FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[networkId,context.tenantId,context.id])).rows[0];
        if (!saved || digest(saved.signing_context)!==digest(context) || !['awaiting_authority','signing','under_review'].includes(saved.status) || !await preflight(context)) throw fail('TON_SIGNING_PREFLIGHT_REJECTED');
      }
      await rpc.verifyNetworkIdentity();
      const expiresAt = Math.min(now() + 60000, new Date(row.expires_at).getTime());
      return { status: 'approved', ...(walwelTransfer?{walwelAuthorized:true}:{}), capability: issueCapability(privateKey, context, expiresAt, now()) };
    }
  };
}
