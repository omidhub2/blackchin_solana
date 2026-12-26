import {TON,address,atomic,assetId,fail} from './domain.mjs';
import {parseAtomic} from '../../src/core/networks/amounts.js';
import {transaction} from './storage.mjs';
export function createTonSettings({db,rpc}){
  const audit=(client,tenantId,actor,event,details)=>client.query('INSERT INTO ton_audit(network_id,tenant_id,actor,event,details) VALUES($1,$2,$3,$4,$5::jsonb)',[TON.id,tenantId,actor,event,JSON.stringify(details)]);
  return {
    async previewToken({contract}){const verified=await rpc.inspectToken(contract),old=(await db.query('SELECT * FROM ton_assets WHERE id=$1',[assetId(verified.contract)])).rows[0];return {...verified,assetId:assetId(verified.contract),registered:!!old,enabled:old?.enabled===true,canEnable:true,identityChanged:!!old&&(old.code_hash!==verified.codeHash||old.decimals!==verified.decimals)};},
    async token(reviewer,{contract,decimals,symbol,expectedCodeHash,enabled=false}){
      const verified=await rpc.inspectToken(contract);if(verified.decimals!==decimals||verified.symbol!==symbol||verified.codeHash!==expectedCodeHash)throw fail('TOKEN_PREVIEW_CHANGED');
      return transaction(db,async client=>{const id=assetId(verified.contract),old=(await client.query('SELECT * FROM ton_assets WHERE id=$1 FOR UPDATE',[id])).rows[0];if(old&&(old.code_hash!==verified.codeHash||old.decimals!==decimals))throw fail('TOKEN_IDENTITY_CHANGED');
        await client.query("INSERT INTO ton_assets(network_id,id,symbol,name,kind,decimals,master_address,code_hash,enabled) VALUES($1,$2,$3,$4,'jetton',$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET enabled=EXCLUDED.enabled",[TON.id,id,symbol,verified.name,decimals,verified.contract,verified.codeHash,enabled===true]);await audit(client,null,reviewer,'asset.configured',{assetId:id,enabled:enabled===true});return {assetId:id,...verified,enabled:enabled===true};});
    },
    async policy(reviewer,{tenantId,maxSingleUsd,dailyLimitUsd,maxFeeAtomic,enabled=true,frozen=true,expectedVersion=0}){
      if(typeof tenantId!=='string'||! /^[1-9][0-9]*$/.test(tenantId)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0)throw fail('INVALID_POLICY');
      const single=parseAtomic(maxSingleUsd,6),daily=parseAtomic(dailyLimitUsd,6);atomic(single);atomic(daily);atomic(maxFeeAtomic);if(BigInt(daily)<BigInt(single))throw fail('INVALID_POLICY');
      return transaction(db,async client=>{await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[TON.id+':usd-quota:'+tenantId]);const old=(await client.query('SELECT * FROM ton_network_policies WHERE network_id=$1 AND tenant_id=$2 FOR UPDATE',[TON.id,tenantId])).rows[0];if(Number(old?.version??0)!==expectedVersion)throw fail('POLICY_VERSION_CONFLICT');const changed=!old||old.max_single_usd_micro!==single||old.daily_usd_micro!==daily||old.max_fee!==maxFeeAtomic,actualFrozen=changed||frozen!==false;
        await client.query('INSERT INTO ton_network_policies(network_id,tenant_id,max_single_usd_micro,daily_usd_micro,max_fee,enabled,frozen) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(network_id,tenant_id) DO UPDATE SET max_single_usd_micro=EXCLUDED.max_single_usd_micro,daily_usd_micro=EXCLUDED.daily_usd_micro,max_fee=EXCLUDED.max_fee,enabled=EXCLUDED.enabled,frozen=EXCLUDED.frozen,version=ton_network_policies.version+1,updated_at=now()',[TON.id,tenantId,single,daily,maxFeeAtomic,enabled===true,actualFrozen]);await audit(client,tenantId,reviewer,'network_policy.configured',{version:expectedVersion+1,frozen:actualFrozen});return {version:expectedVersion+1,frozen:actualFrozen,mode:'network-usd'};});
    },
    async destination(reviewer,{tenantId,destination,label,action}){
      const value=address(destination);if(! /^[1-9][0-9]*$/.test(tenantId??'')||typeof label!=='string'||!label.trim()||label.length>100||!['request','approve','revoke','reactivate'].includes(action))throw fail('INVALID_DESTINATION');
      return transaction(db,async client=>{const old=(await client.query('SELECT * FROM ton_destinations WHERE network_id=$1 AND tenant_id=$2 AND address=$3 FOR UPDATE',[TON.id,tenantId,value])).rows[0];
        if(!old&&action==='request')await client.query('INSERT INTO ton_destinations(network_id,tenant_id,address,label,created_by) VALUES($1,$2,$3,$4,$5)',[TON.id,tenantId,value,label.trim(),reviewer]);
        else{if(!old||action==='request'||action==='approve'&&(old.status!=='pending'||old.created_by===reviewer)||action==='reactivate'&&old.status!=='revoked')throw fail('DESTINATION_REVIEW_CONFLICT');const status=action==='approve'?'active':action==='revoke'?'revoked':'pending';await client.query("UPDATE ton_destinations SET status=$4,approved_by=$5,label=$6,created_by=CASE WHEN $4='pending' THEN $7 ELSE created_by END WHERE network_id=$1 AND tenant_id=$2 AND address=$3",[TON.id,tenantId,value,status,status==='active'?reviewer:null,label.trim(),reviewer]);}
        await audit(client,tenantId,reviewer,'destination.'+action,{address:value});return {address:value,action};});
    }
  };
}
