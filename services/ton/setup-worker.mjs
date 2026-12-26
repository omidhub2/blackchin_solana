import {randomUUID} from 'node:crypto';
import {TON,address,fail} from './domain.mjs';
import {transaction,emit} from './storage.mjs';
import {walletFromPublicKey} from './wallet.mjs';

export function createSetupWorker({db,signer,authority,authorize,registerAccount=async()=>{},now=Date.now}){
  if(typeof authorize!=='function')throw fail('TON_PRIVATE_AUTHORIZATION_REQUIRED');
  let running=false,cursor=null;
  return {async run(){
    if(running)return;running=true;
    try{
      const rows=(await db.query("SELECT * FROM ton_operations WHERE network_id=$1 AND status='awaiting_authority' AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 20",[TON.id,cursor])).rows;
      cursor=rows.length===20?rows.at(-1).id:null;let firstError;
      for(const row of rows)try{await transaction(db,async client=>{
        const current=(await client.query('SELECT * FROM ton_operations WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE',[TON.id,row.tenant_id,row.id])).rows[0];
        if(current?.status!=='awaiting_authority')return;
        const context=current.context;
        if(context.id!==row.id||context.tenantId!==row.tenant_id||context.networkId!==TON.id||context.chainId!==TON.chainId)throw fail('TON_SETUP_CONTEXT_MISMATCH');
        let saved=await signer.lookup(context,now()>context.expiresAt+120000);
        if(saved.status==='cancelled'){
          await client.query("UPDATE ton_operations SET status='failed',result=$4::jsonb WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[TON.id,row.tenant_id,row.id,JSON.stringify({errorCode:'UNSIGNED_AUTHORITY_EXPIRED'})]);
          if(row.kind==='create')await client.query("UPDATE ton_roots SET status='failed' WHERE network_id=$1 AND tenant_id=$2 AND id=$3 AND status='provisioning'",[TON.id,row.tenant_id,context.rootId]);
          await emit(client,row.tenant_id,'wallet.setup.failed',{operationId:row.id,rootId:context.rootId});return;
        }
        if(saved.status!=='completed'){
          if(now()>=context.expiresAt)return;
          await authority.enqueue(context);const grant=await authority.grant(context);
          if(grant.status==='rejected'){
            const cancelled=await signer.lookup(context,true,grant.cancellationCapability);
            if(cancelled.status==='cancelled'){
              await client.query("UPDATE ton_operations SET status='rejected',result=$4::jsonb WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[TON.id,row.tenant_id,row.id,JSON.stringify({errorCode:'AUTHORITY_REQUEST_REJECTED'})]);
              if(row.kind==='create')await client.query("UPDATE ton_roots SET status='failed' WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[TON.id,row.tenant_id,context.rootId]);
              await emit(client,row.tenant_id,'wallet.setup.rejected',{operationId:row.id});return;
            }if(cancelled.status==='completed')saved=cancelled;else return;
          }else if(grant.status!=='approved')return;
          if(saved.status!=='completed'){
          if(!await authorize(context))throw fail('TON_AUTHORIZATION_REVOKED');
          saved={status:'completed',result:await signer.execute(context,grant.capability)};
          }
        }
        let result;
        if(row.kind==='create'){
          if(saved.result.rootId!==context.rootId||saved.result.walletVersion!=='v5r1')throw fail('TON_SETUP_RESULT_MISMATCH');
          await client.query("UPDATE ton_roots SET status='active' WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[TON.id,row.tenant_id,context.rootId]);result={rootId:context.rootId};
        }else{
          if(saved.result.rootId!==context.rootId||saved.result.accountIndex!==context.accountIndex||saved.result.walletVersion!=='v5r1')throw fail('TON_SETUP_RESULT_MISMATCH');
          const value=address(saved.result.address);
          if(saved.result.publicKey&&walletFromPublicKey(saved.result.publicKey).address.toRawString()!==value)throw fail('TON_SETUP_RESULT_MISMATCH');
          await client.query("INSERT INTO ton_accounts(network_id,tenant_id,root_id,id,account_index,address,wallet_version,public_key) VALUES($1,$2,$3,$4,$5,$6,'v5r1',$7) ON CONFLICT(network_id,tenant_id,root_id,account_index) DO NOTHING",[TON.id,row.tenant_id,context.rootId,randomUUID(),context.accountIndex,value,saved.result.publicKey??null]);
          const account=(await client.query('SELECT * FROM ton_accounts WHERE network_id=$1 AND tenant_id=$2 AND root_id=$3 AND account_index=$4',[TON.id,row.tenant_id,context.rootId,context.accountIndex])).rows[0];
          if(account?.address!==value)throw fail('TON_SETUP_RESULT_MISMATCH');
          await registerAccount(client,account);
          result={rootId:context.rootId,accountId:account.id,accountIndex:context.accountIndex,address:value,walletVersion:'v5r1'};
        }
        await client.query("UPDATE ton_operations SET status='completed',result=$4::jsonb WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[TON.id,row.tenant_id,row.id,JSON.stringify(result)]);
        await emit(client,row.tenant_id,'wallet.'+row.kind+'.completed',result);
      });}catch(error){firstError??=error;}
      if(firstError)throw firstError;
    }finally{running=false;}
  }};
}
