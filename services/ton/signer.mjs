import { randomBytes } from 'node:crypto';
import { digest } from '../../src/core/networks/canonical.js';
import { verifyCapability } from '../tron/security.mjs';
import { TON, fail } from './domain.mjs';
import { walletAddress, walletIdentity, signIntent } from './wallet.mjs';

export function createTonSigner({ db, cipher, authorityPublicKey, now = Date.now }) {
  function validate(context) {
    if (!context || context.networkId !== TON.id || context.chainId !== TON.chainId || !['create', 'derive', 'sign'].includes(context.operation) ||
        typeof context.tenantId !== 'string' || !/^[1-9][0-9]*$/.test(context.tenantId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(context.id ?? '') ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(context.rootId ?? '') || !Number.isSafeInteger(context.expiresAt)) throw fail('TON_SIGNER_CONTEXT_REJECTED');
  }
  return {
    async health() {
      const rows = (await db.query('SELECT network_id,chain_id FROM ton_signer_instance')).rows;
      if (rows.length !== 1 || rows[0].network_id !== TON.id || rows[0].chain_id !== TON.chainId) throw fail('TON_SIGNER_DATABASE_MISMATCH');
      return {ready:true,networkId:TON.id,chainId:TON.chainId};
    },
    // Called only over the separately authenticated worker transport. Cancellation
    // shares the execute lock, so it cannot race a signing transaction in flight.
    async lookup(context, cancelExpired = false, cancellationCapability = null) {
      validate(context);
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [TON.id + ':' + context.tenantId + ':' + context.rootId]);
        const row = (await client.query('SELECT context_hash,result,cancelled,cancelled_reason FROM ton_signer_intents WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [TON.id,context.tenantId,context.id])).rows[0];
        if(row && row.context_hash !== digest(context)) throw fail('SIGNER_IDEMPOTENCY_CONFLICT');
        if(!row && cancelExpired) {
          if(cancellationCapability){const claims=verifyCapability(authorityPublicKey,cancellationCapability,{...context,operation:'cancel',cancellationReason:'authority_rejected'},now());await client.query('INSERT INTO ton_signer_grants(jti,request_id) VALUES($1,$2)',[claims.jti,context.id]);}
          else if(now() <= context.expiresAt + 120000) throw fail('TON_SIGNER_CANCELLATION_TOO_EARLY');
          await client.query('INSERT INTO ton_signer_intents(network_id,tenant_id,id,context_hash,result,cancelled,cancelled_reason) VALUES($1,$2,$3,$4,NULL,true,$5)', [TON.id,context.tenantId,context.id,digest(context),cancellationCapability?'authority_rejected':'expired']);
        }
        await client.query('COMMIT');
        return row ? row.cancelled ? {status:'cancelled'} : {status:'completed',result:row.result} : {status:cancelExpired?'cancelled':'not_found'};
      } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
      finally {client.release();}
    },
    async execute(context, capability) {
      validate(context);
      if(context.expiresAt <= now() || context.expiresAt > now()+900000) throw fail('TON_SIGNER_CONTEXT_REJECTED');
      const claims = verifyCapability(authorityPublicKey, capability, context, now());
      const client = await db.connect(); let seed;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [TON.id + ':' + context.tenantId + ':' + context.rootId]);
        if(context.expiresAt <= now()) throw fail('TON_SIGNER_CONTEXT_REJECTED');
        const saved = (await client.query('SELECT context_hash,result,cancelled FROM ton_signer_intents WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [TON.id, context.tenantId, context.id])).rows[0];
        if (saved) { if (saved.context_hash !== digest(context)) throw fail('SIGNER_IDEMPOTENCY_CONFLICT'); if(saved.cancelled) throw fail('TON_SIGNER_INTENT_CANCELLED'); await client.query('COMMIT'); return saved.result; }
        await client.query('INSERT INTO ton_signer_grants(jti,request_id) VALUES($1,$2)', [claims.jti, context.id]);
        const aad = `blackchin:ton:v1:${TON.id}:${context.tenantId}:${context.rootId}:seed`;
        let result;
        if (context.operation === 'create') {
          seed = randomBytes(32);
          const envelope = await cipher.encrypt(seed, { aad });
          await client.query('INSERT INTO ton_signer_roots(network_id,tenant_id,id,envelope) VALUES($1,$2,$3,$4::jsonb)', [TON.id, context.tenantId, context.rootId, JSON.stringify(envelope)]);
          result = { rootId: context.rootId, walletVersion: 'v5r1', firstAddress: walletAddress(seed, 0) };
        } else {
          const root = (await client.query('SELECT envelope FROM ton_signer_roots WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [TON.id, context.tenantId, context.rootId])).rows[0];
          if (!root) throw fail('SIGNER_ROOT_NOT_FOUND');
          seed = await cipher.decrypt(root.envelope, { aad });
          result = context.operation === 'derive' ? { rootId: context.rootId, accountIndex: context.accountIndex, ...walletIdentity(seed,context.accountIndex) } : signIntent(seed, context, now());
        }
        await client.query('INSERT INTO ton_signer_intents(network_id,tenant_id,id,context_hash,result) VALUES($1,$2,$3,$4,$5::jsonb)', [TON.id, context.tenantId, context.id, digest(context), JSON.stringify(result)]);
        await client.query('COMMIT'); return result;
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { seed?.fill(0); client.release(); }
    },
  };
}
