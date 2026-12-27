import {assertNetworkChildDestination} from '../../src/core/wallets/child-destination.js';
import {randomUUID} from 'node:crypto';
import {TON,address,atomic,fail} from './domain.mjs';
import {parseAtomic,formatAtomic} from '../../src/core/networks/amounts.js';
import {digest} from '../../src/core/networks/canonical.js';
import {transaction,emit} from './storage.mjs';
import {walwelTransferFeeCeiling} from '../../src/infrastructure/security/walwel-transfer-proof.js';

const tenant=value=>{if(typeof value!=='string'||! /^[1-9][0-9]{0,18}$/.test(value))throw fail('TENANT_REQUIRED');return value;};
const uuid=value=>{if(typeof value!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))throw fail('INVALID_RESOURCE_ID');return value;};
export const publicWithdrawal=row=>({id:row.id,networkId:TON.id,idempotencyKey:row.idempotency_key,status:row.status,accountId:row.account_id,assetId:row.asset_id,to:row.destination,amountAtomic:row.amount_atomic,hash:row.transaction_hash,messageHash:row.normalized_message_hash,errorCode:row.result?.errorCode??null,createdAt:row.created_at});

export function createTonEngine({db,rpc,executionEnabled=false,withdrawalsEnabled=false,certifySetup=null,prepareTransfer=null,policy=null,now=Date.now}) {
  const query=(sql,args=[])=>db.query(sql,[TON.id,...args]);
  function execution(){if(!executionEnabled)throw fail('TON_EXECUTION_DISABLED','TON execution is not activated',503);}
  async function selectedAsset(id,client=db){const row=(await client.query('SELECT * FROM ton_assets WHERE network_id=$1 AND id=$2 AND enabled=true',[TON.id,id])).rows[0];if(!row)throw fail('ASSET_NOT_ENABLED');return row;}
  const destinationRule = (tenantId, owned, to, executor = db) => assertNetworkChildDestination({db:executor,table:'ton_accounts',networkId:TON.id,tenantId,account:owned,to,normalize:address,error:(message,code,status)=>fail(code,message,status)});
  async function account(tenantId,accountId,client=db,lock=false){
    const row=(await client.query(`SELECT a.*,r.status AS root_status FROM ton_accounts a JOIN ton_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id WHERE a.network_id=$1 AND a.tenant_id=$2 AND a.id=$3${lock?' FOR UPDATE OF a':''}`,[TON.id,tenant(tenantId),uuid(accountId)])).rows[0];
    if(!row)throw fail('ACCOUNT_NOT_FOUND','Account not found',404);if(row.status!=='active'||row.root_status!=='active')throw fail('WALLET_INACTIVE');return row;
  }
  function setupContext(tenantId,rootId,operation,requester,extra={}){
    const context={networkId:TON.id,chainId:TON.chainId,id:randomUUID(),rootId,tenantId,operation,requester,expiresAt:now()+900000,...extra};
    if(requester?.kind==='tenant'&&certifySetup)context.setupProof=certifySetup(context);return context;
  }
  async function operation(client,context){await client.query('INSERT INTO ton_operations(network_id,tenant_id,id,kind,context,context_hash,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',[TON.id,context.tenantId,context.id,context.operation,JSON.stringify(context),digest(context),new Date(context.expiresAt)]);}
  return {
    async overview(tenantId=null){const counts={};for(const [name,table]of Object.entries({roots:'ton_roots',accounts:'ton_accounts',withdrawals:'ton_withdrawals',transactions:'ton_deposits'}))counts[name]=Number((await query(`SELECT count(*)::text AS count FROM ${table} WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2)`,[tenantId===null?null:tenant(tenantId)])).rows[0].count);return {networkId:TON.id,counts,executionEnabled};},
    async health(){
      const instance=(await db.query('SELECT * FROM ton_instance')).rows;
      if(instance.length!==1||instance[0].network_id!==TON.id||instance[0].chain_id!==TON.chainId)throw fail('TON_DATABASE_IDENTITY_MISMATCH');
      const head=await rpc.verifyNetworkIdentity();
      if(head.init.root_hash!==instance[0].zerostate_root_hash)throw fail('TON_DATABASE_IDENTITY_MISMATCH');
      const workers=(await db.query('SELECT * FROM ton_worker_health')).rows;
      const required=['custody','scanner',...(withdrawalsEnabled?['withdrawals']:[])];
      const fresh=required.every(name=>workers.some(row=>row.name===name&&row.status==='ok'&&now()-new Date(row.last_success).getTime()>=0&&now()-new Date(row.last_success).getTime()<60000));
      const behind=Number((await db.query("SELECT count(*)::text AS count FROM ton_scanner_cursors c JOIN ton_assets a ON a.id=c.asset_id WHERE c.network_id=$1 AND a.enabled=true AND (c.status<>'running' OR c.caught_up=false OR c.last_polled_at IS NULL OR c.last_polled_at<now()-interval '120 seconds')",[TON.id])).rows[0].count);
      return {ready:true,networkId:TON.id,chainId:TON.chainId,symbol:TON.symbol,policyMode:'network-usd',withdrawalsEnabled:withdrawalsEnabled&&!!prepareTransfer&&!!policy,executionReady:executionEnabled&&fresh&&behind===0,scanner:{caughtUp:behind===0,watchesBehind:behind},workers};
    },
    async assets(){return {items:(await query('SELECT * FROM ton_assets WHERE network_id=$1 ORDER BY kind,id')).rows.map(row=>({...row,contract_address:row.master_address}))};},
    async roots(tenantId=null){return {items:(await query('SELECT * FROM ton_roots WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2) ORDER BY created_at DESC LIMIT 200',[tenantId===null?null:tenant(tenantId)])).rows};},
    async accounts(tenantId=null,rootId=null){return {items:(await query('SELECT * FROM ton_accounts WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2) AND ($3::uuid IS NULL OR root_id=$3) ORDER BY root_id,account_index LIMIT 500',[tenantId===null?null:tenant(tenantId),rootId===null?null:uuid(rootId)])).rows};},
    async createRoot(tenantId,{label,ownerId=null,kind='hd'},requester=null){
      execution();tenant(tenantId);
      if(typeof label!=='string'||!label.trim()||label.length>100||!['hd','hot'].includes(kind))throw fail('INVALID_WALLET_INPUT');
      if(ownerId!==null)uuid(ownerId);
      const rootId=randomUUID(),context=setupContext(tenantId,rootId,'create',requester);
      await transaction(db,async client=>{
        await client.query('INSERT INTO ton_roots(network_id,tenant_id,id,label,owner_id,kind) VALUES($1,$2,$3,$4,$5,$6)',[TON.id,tenantId,rootId,label.trim(),ownerId,kind]);
        await operation(client,context);await emit(client,tenantId,'wallet.provisioning',{rootId,operationId:context.id});
      });
      return {rootId,operationId:context.id,status:context.setupProof?'processing':'awaiting_authority',requiresAuthorityApproval:!context.setupProof};
    },
    async derive(tenantId,rootId,count=1,requester=null){
      execution();tenant(tenantId);uuid(rootId);
      if(!Number.isInteger(count)||count<1||count>50)throw fail('INVALID_CHILD_COUNT');
      return transaction(db,async client=>{
        const root=(await client.query('SELECT * FROM ton_roots WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE',[TON.id,tenantId,rootId])).rows[0];
        if(root?.status!=='active')throw fail('ROOT_NOT_ACTIVE');
        const start=Number(root.next_index);if(start+count>2147483648||root.kind==='hot'&&(start!==0||count!==1))throw fail('CHILD_LIMIT_EXCEEDED');
        const operations=[];let manual=false;
        for(let index=start;index<start+count;index++){const context=setupContext(tenantId,rootId,'derive',requester,{accountIndex:index});await operation(client,context);operations.push({operationId:context.id,accountIndex:index});manual||=!context.setupProof;}
        await client.query('UPDATE ton_roots SET next_index=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[TON.id,tenantId,rootId,start+count]);
        return {rootId,operations,status:manual?'awaiting_authority':'processing',requiresAuthorityApproval:manual};
      });
    },
    async balance(tenantId,accountId,assetId){
      const owned=await account(tenantId,accountId),asset=await selectedAsset(assetId);await rpc.verifyNetworkIdentity();
      const info=asset.kind==='native'?await rpc.balance(owned.address):await rpc.jettonWallet(asset.master_address,owned.address);
      return {networkId:TON.id,accountId,assetId:asset.id,symbol:asset.symbol,decimals:asset.decimals,amountAtomic:info.amountAtomic,amount:formatAtomic(info.amountAtomic,asset.decimals)};
    },
    async estimate(tenantId,input){
      if(!prepareTransfer)throw fail('TON_FEE_ADAPTER_NOT_READY','TON fee validation is not activated',503);
      const owned=await account(tenantId,input.accountId),asset=await selectedAsset(input.assetId),amountAtomic=parseAtomic(input.amount,asset.decimals);atomic(amountAtomic);
      const to=address(input.to);await destinationRule(tenantId,owned,to);if(to===owned.address)throw fail('SELF_TRANSFER_REJECTED');
      const prepared=await prepareTransfer({account:owned,asset,to,amountAtomic,comment:input.comment??''});
      await rpc.verifyNetworkIdentity();return {networkId:TON.id,assetId:asset.id,symbol:asset.symbol,decimals:asset.decimals,...prepared,
        ...(prepared.feeSponsor?{feeSponsored:true,feePayer:prepared.feeSponsor.from}:{})};
    },
    async submit(tenantId,key,input,requester=null){
      execution();tenant(tenantId);
      if(!withdrawalsEnabled||!prepareTransfer||!policy)throw fail('WITHDRAWALS_DISABLED','TON withdrawals are not activated',403);
      if(typeof key!=='string'||! /^[A-Za-z0-9._:-]{1,128}$/.test(key))throw fail('INVALID_IDEMPOTENCY_KEY');
      const to=address(input.to),asset=await selectedAsset(input.assetId),amountAtomic=parseAtomic(input.amount,asset.decimals);atomic(amountAtomic);
      const comment=input.comment??'';if(typeof comment!=='string'||Buffer.byteLength(comment)>120)throw fail('TON_COMMENT_TOO_LONG');
      const requestHash=digest({networkId:TON.id,tenantId,accountId:input.accountId,assetId:asset.id,to,amountAtomic,comment});
      return transaction(db,async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[TON.id+':idempotency:'+tenantId+':'+key]);
        const previous=(await client.query('SELECT * FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND idempotency_key=$3',[TON.id,tenantId,key])).rows[0];
        if(previous){if(previous.request_hash!==requestHash)throw fail('IDEMPOTENCY_CONFLICT');return {...publicWithdrawal(previous),replayed:true};}
        const owned=await account(tenantId,input.accountId,client,true);await destinationRule(tenantId,owned,to,client);if(to===owned.address)throw fail('SELF_TRANSFER_REJECTED');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[TON.id+':root-withdrawal:'+tenantId+':'+owned.root_id]);
        const rootPending=(await client.query("SELECT w.signing_context FROM ton_withdrawals w JOIN ton_accounts a ON a.network_id=w.network_id AND a.tenant_id=w.tenant_id AND a.id=w.account_id WHERE w.network_id=$1 AND w.tenant_id=$2 AND a.root_id=$3 AND w.status NOT IN('confirmed','failed','expired')",[TON.id,tenantId,owned.root_id])).rows;
        if (rootPending.some(row=>row.signing_context?.feeSponsor)) throw fail('TON_SPONSOR_WITHDRAWAL_IN_PROGRESS');
        const pending=(await client.query("SELECT id FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND account_id=$3 AND status NOT IN('confirmed','failed','expired')",[TON.id,tenantId,owned.id])).rows;
        if(pending.length)throw fail('WALLET_WITHDRAWAL_IN_PROGRESS');
        const budget=requester?.purpose==='walwel'?{max_fee:walwelTransferFeeCeiling(requester.walwelProof)}:await policy.check(client,tenantId,asset,amountAtomic,to,requester);
        const prepared=await prepareTransfer({account:owned,asset,to,amountAtomic,comment});
        if (prepared.feeSponsor && rootPending.length) throw fail('TON_SPONSOR_WITHDRAWAL_IN_PROGRESS');
        if (input.expectedFeeSponsored!==undefined && input.expectedFeeSponsored!==Boolean(prepared.feeSponsor)) throw fail('WALWEL_FEE_REVIEW_REQUIRED');
        if(requester?.purpose!=='walwel'&&BigInt(prepared.maxFeeAtomic)>BigInt(budget.max_fee))throw fail('NETWORK_FEE_LIMIT_EXCEEDED');
        // Only protocol fields from the trusted adapter enter the signed context.
        // User input cannot supply seqno, source state, Jetton identity or expiry.
        const {seqno,sourceState,recipientState,jettonWallet,jettonWalletVerified,attachedNativeAtomic,queryId}=prepared;
        const ceiling=requester?.purpose==='walwel'?walwelTransferFeeCeiling(requester.walwelProof):String(budget.max_fee);
        if(BigInt(prepared.maxFeeAtomic)>BigInt(ceiling))throw fail('WALWEL_FEE_REVIEW_REQUIRED');
        const maxFee=BigInt(ceiling)<BigInt(budget.max_fee)?ceiling:String(budget.max_fee);
        const context={networkId:TON.id,chainId:TON.chainId,id:randomUUID(),operation:'sign',tenantId,rootId:owned.root_id,accountId:owned.id,accountIndex:Number(owned.account_index),idempotencyKey:key,from:owned.address,to,asset,amountAtomic,comment,maxFeeAtomic:maxFee,seqno,sourceState,recipientState,validUntil:Math.floor(now()/1000)+900,expiresAt:now()+900000,requester,...(requester?.purpose==='walwel'?{walwelUserPolicy:true}:{usdQuote:budget.usdQuote})};
        if(asset.kind==='jetton')Object.assign(context,{jettonWallet,jettonWalletVerified,attachedNativeAtomic,queryId});
        if(prepared.feeSponsor)context.feeSponsor=prepared.feeSponsor;
        const row=(await client.query(`INSERT INTO ton_withdrawals(network_id,tenant_id,id,account_id,idempotency_key,request_hash,asset_id,destination,amount_atomic,max_fee_atomic,status,signing_context)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'awaiting_authority',$11::jsonb) RETURNING *`,[TON.id,tenantId,context.id,owned.id,key,requestHash,asset.id,to,amountAtomic,maxFee,JSON.stringify(context)])).rows[0];
        if(requester?.purpose!=='walwel')await policy.record(client,tenantId,context.id,budget.usdQuote);
        await emit(client,tenantId,'withdrawal.awaiting_authority',{...publicWithdrawal(row)});
        return {...publicWithdrawal(row),requiresAuthorityApproval:requester?.purpose!=='walwel'};
      });
    },
    async withdrawal(tenantId,key){const row=(await query('SELECT * FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND idempotency_key=$3',[tenant(tenantId),key])).rows[0];if(!row)throw fail('WITHDRAWAL_NOT_FOUND','Withdrawal not found',404);return publicWithdrawal(row);},
    async list(tenantId,resource){const table={withdrawals:'ton_withdrawals',deposits:'ton_deposits',transactions:'ton_deposits',operations:'ton_operations',policies:'ton_network_policies',destinations:'ton_destinations',history:'ton_withdrawal_history',activity:'ton_audit',receipts:'ton_withdrawal_history'}[resource];if(!table)throw fail('RESOURCE_NOT_FOUND');const rows=(await query(`SELECT * FROM ${table} WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2) LIMIT 200`,[tenantId===null?null:tenant(tenantId)])).rows;return {networkId:TON.id,items:resource==='withdrawals'?rows.map(publicWithdrawal):resource==='policies'?rows.map(row=>({...row,policy_mode:'network-usd'})):['deposits','transactions'].includes(resource)?rows.map(row=>({...row,tx_hash:row.transaction_hash,counterparty:row.evidence?.from,status:'confirmed',direction:'deposit',block_number:row.masterchain_seqno})):rows};},
    async tagHot(tenantId,accountId,enabled){await account(tenantId,accountId);if(typeof enabled!=='boolean')throw fail('INVALID_HOT_FLAG');await query('UPDATE ton_accounts SET is_hot=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[tenantId,accountId,enabled]);return {accountId,isHot:enabled};},
  };
}
