import {TON,fail,transactionHash} from './domain.mjs';
import {digest} from '../../src/core/networks/canonical.js';
import {normalizedExternalHash} from './wallet.mjs';
import {transaction,emit} from './storage.mjs';

const terminal=new Set(['confirmed','failed','expired']);
const statuses=new Set(['awaiting_authority','signing','signed','broadcasting','processing','under_review',...terminal]);

// Every dependency talks to one authenticated TON identity. The private
// authorizer must re-check live credentials, policy and the reviewed MFA proof.
export function createWithdrawalWorker({db,signer,authority,rpc,authorize,reconcile,now=Date.now}) {
  if(typeof authorize!=='function'||typeof reconcile!=='function')throw fail('TON_PRIVATE_AUTHORIZATION_REQUIRED');
  async function change(row,status,evidence={},signed=null) {
    if(!statuses.has(status))throw fail('TON_WITHDRAWAL_STATUS_INVALID');
    return transaction(db,async client=>{
      const current=(await client.query('SELECT * FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE',[TON.id,row.tenant_id,row.id])).rows[0];
      if(!current||terminal.has(current.status))return current;
      const saved=(await client.query(`UPDATE ton_withdrawals SET status=$4,result=$5::jsonb,updated_at=now(),
        signed_boc=COALESCE($6,signed_boc),message_hash=COALESCE($7,message_hash),normalized_message_hash=COALESCE($8,normalized_message_hash),
        transaction_hash=COALESCE($9,transaction_hash),trace_id=COALESCE($10,trace_id)
        WHERE network_id=$1 AND tenant_id=$2 AND id=$3 RETURNING *`,[TON.id,row.tenant_id,row.id,status,JSON.stringify(evidence),
        signed?.signedBoc??null,signed?.messageHash??null,signed?.normalizedMessageHash??null,evidence.transactionHash??null,evidence.traceId??null])).rows[0];
      await client.query('INSERT INTO ton_withdrawal_history(network_id,tenant_id,withdrawal_id,status,evidence) VALUES($1,$2,$3,$4,$5::jsonb)',[TON.id,row.tenant_id,row.id,status,JSON.stringify(evidence)]);
      if(status==='failed'||status==='expired')await client.query('UPDATE ton_usd_reservations SET released_at=now() WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3',[TON.id,row.tenant_id,row.id]);
      await emit(client,row.tenant_id,'withdrawal.'+status,{id:row.id,idempotencyKey:row.idempotency_key,status,...evidence});
      return saved;
    });
  }
  async function process(tenantId,id) {
    const lock=await db.connect();let locked=false;
    try{
      locked=(await lock.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked',[TON.id+':withdrawal:'+tenantId+':'+id])).rows[0].locked;
      if(!locked)return;
      let row=(await db.query('SELECT * FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[TON.id,tenantId,id])).rows[0];
      if(!row||terminal.has(row.status))return;
      const context=row.signing_context;
      if(context.networkId!==TON.id||context.chainId!==TON.chainId||context.id!==row.id||context.tenantId!==row.tenant_id||context.accountId!==row.account_id||context.idempotencyKey!==row.idempotency_key||context.to!==row.destination||context.amountAtomic!==row.amount_atomic||context.maxFeeAtomic!==row.max_fee_atomic||context.asset?.id!==row.asset_id)throw fail('TON_WITHDRAWAL_CONTEXT_MISMATCH');
      if(row.signed_boc){
        // A business database row alone is never evidence that Authority issued
        // a capability. Match the private signer's committed immutable result.
        const saved=await signer.lookup(context);
        if(saved.status!=='completed'||saved.result?.signedBoc!==row.signed_boc||saved.result.messageHash!==row.message_hash||saved.result.normalizedMessageHash!==row.normalized_message_hash)throw fail('TON_SIGNING_EVIDENCE_MISMATCH');
      }
      if(!row.signed_boc){
        // The signer may have committed while the worker lost the response.
        // Consult durable evidence BEFORE deciding an unsigned expiry/failure.
        const saved=await signer.lookup(context,now()>context.expiresAt+120000);
        if(saved.status==='cancelled')return change(row,'expired',{errorCode:'UNSIGNED_AUTHORITY_EXPIRED'});
        let result=saved.result;
        if(saved.status!=='completed'){
          if(now()>=context.expiresAt)return;
          await authority.enqueue(context);
          const grant=await authority.grant(context);
          if(grant.status==='rejected'){
            const cancelled=await signer.lookup(context,true,grant.cancellationCapability);
            if(cancelled.status==='cancelled')return change(row,'failed',{errorCode:'AUTHORITY_REQUEST_REJECTED'});
            if(cancelled.status==='completed')result=cancelled.result;else return;
          }else if(grant.status!=='approved')return;
          if(!result){
          if(!await authorize(context))throw fail('TON_AUTHORIZATION_REVOKED');
          await rpc.verifyNetworkIdentity();
          row=await change(row,'signing');
          // An error here is an unknown outcome, never permission to unlock.
          result=await signer.execute(context,grant.capability);
          }
        }
        if(result?.from!==context.from||result.seqno!==context.seqno||result.validUntil!==context.validUntil||
          transactionHash(result.normalizedMessageHash)!==normalizedExternalHash(result.signedBoc))throw fail('TON_SIGNING_RESULT_MISMATCH');
        transactionHash(result.messageHash);
        row=await change(row,'signed',{contextHash:digest(context)},result);
      }
      if(row.status==='signed'){
        if(now()>=context.validUntil*1000){
          // Signed expiry alone says nothing about a broadcast by another
          // process/provider. Only finalized reconciliation may release it.
          row=await change(row,'under_review',{errorCode:'TON_SIGNED_MESSAGE_EXPIRED'});
        }else{
          row=await change(row,'broadcasting'); // Commit BEFORE the sole broadcast attempt.
          try{await rpc.broadcast(row.signed_boc);row=await change(row,'processing');}
          catch{return change(row,'under_review',{errorCode:'TON_BROADCAST_OUTCOME_UNKNOWN'});}
        }
      }
      if(['broadcasting','processing','under_review'].includes(row.status)){
        const evidence=await reconcile({context,messageHash:row.message_hash,normalizedMessageHash:row.normalized_message_hash});
        if(!evidence||!['processing','confirmed','failed','under_review'].includes(evidence.status))throw fail('TON_RECONCILIATION_INVALID');
        if(evidence.status==='confirmed'||evidence.status==='failed'){
          if(evidence.finalized!==true||evidence.complete!==true)throw fail('TON_FINALIZED_EVIDENCE_REQUIRED');
          if(evidence.status==='failed'&&evidence.absenceProven===true){if(evidence.normalizedMessageHash!==row.normalized_message_hash||!Number.isSafeInteger(evidence.verifiedHeadSeqno)||evidence.verifiedHeadTime<=context.validUntil+60)throw fail('TON_FINALIZED_EVIDENCE_REQUIRED');}
          else{if(typeof evidence.traceId!=='string')throw fail('TON_FINALIZED_EVIDENCE_REQUIRED');transactionHash(evidence.transactionHash);}
        }
        if(evidence.status!==row.status)await change(row,evidence.status,evidence);
      }
    } finally {if(locked)await lock.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[TON.id+':withdrawal:'+tenantId+':'+id]).catch(()=>{});lock.release();}
  }
  let running=false,cursor=null;
  return {process,async run(){
    if(running)return;running=true;
    try{
      const rows=(await db.query("SELECT tenant_id,id FROM ton_withdrawals WHERE network_id=$1 AND status NOT IN('confirmed','failed','expired') AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 20",[TON.id,cursor])).rows;
      cursor=rows.length===20?rows.at(-1).id:null;
      let firstError;
      for(const row of rows)try{await process(row.tenant_id,row.id);}catch(error){firstError??=error;}
      if(firstError)throw firstError;
    }finally{running=false;}
  }};
}
