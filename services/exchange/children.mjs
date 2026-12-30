import {randomUUID} from 'node:crypto';
import {fail} from '../../apps/walwel/server/auth.mjs';
import {networkById} from '../../src/core/networks/catalog.js';
import {solana} from '../../apps/walwel/server/core.mjs';
import {normalizeTonAddress} from '../../src/core/networks/ton-address.js';
const atomic=value=>typeof value==='string'&&/^\d+$/.test(value);
const decimal=(value,places)=>{const v=BigInt(value),scale=10n**BigInt(places);return String(v/scale)+(places?('.'+String(v%scale).padStart(places,'0')).replace(/\.?0+$/,''):'')};
export function createExchangeChildren({db,auth,core,config}){
 const roots=config.roots??{};
 const supported=['bsc-mainnet','ethereum-mainnet','polygon-mainnet','solana-mainnet','tron-mainnet','ton-mainnet'];
 const depositSessionGrant=Symbol('verified deposit session');
 function network(id='solana-mainnet'){const n=networkById(id);if(!supported.includes(n.id))throw fail('Unsupported Exchange network');return n}
 const prefix=n=>n.family==='solana'?'':'/networks/'+n.id;
 async function owned(user,id,networkId){const row=(await db.query('SELECT * FROM exchange_child_accounts WHERE id=$1 AND user_id=$2',[id,user.id])).rows[0];if(!row||networkId&&row.network_id!==networkId)throw fail('Account not found.','NOT_FOUND',404);return row}
 const mapped=row=>({id:row.id,rootId:row.network_id,label:'Exchange · existing core HD',address:row.address,index:Number(row.account_index),kind:'hd_child',networkId:row.network_id});
 function validAddress(n,value){if(typeof value!=='string')return false;if(n.family==='solana')return solana.validateAddress(value);if(n.family==='evm')return /^0x[0-9a-f]{40}$/i.test(value)&&!/^0x0{40}$/i.test(value);if(n.family==='tron')return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value);try{normalizeTonAddress(value);return true}catch{return false}}
 async function finish(user,request){
  if(request.state!=='processing')return {id:request.id,state:request.state};
  const n=network(request.network_id);let child;
  if(n.family==='solana')child=await core.request('GET','/hd-wallets/'+encodeURIComponent(request.core_root_id)+'/accounts/'+request.account_index);
  else{
   const rows=(await core.request('GET',prefix(n)+'/accounts?rootId='+encodeURIComponent(request.core_root_id))).items??[];
   child=rows.find(a=>Number(a.account_index)===Number(request.account_index));
   if(!child||child.status!=='active')return {id:request.id,state:'processing'};
   if(child.network_id!==n.id||String(child.tenant_id)!==String(config.coreTenantId)||child.root_id!==request.core_root_id)throw fail('Core Child identity mismatch.','CORE_IDENTITY_MISMATCH',503);
  }
  const index=Number(child.account_index??child.accountIndex),address=child.address??child.publicKey;
  if(!Number.isSafeInteger(index)||index!==Number(request.account_index)||!validAddress(n,address))throw fail('Core Child identity mismatch.','CORE_IDENTITY_MISMATCH',503);
  if(n.family==='solana'&&(String(child.hdWalletId)!==request.core_root_id||child.network!=='mainnet-beta'))throw fail('Core Child root mismatch.','CORE_IDENTITY_MISMATCH',503);
  if(child.id===undefined||child.id===null)throw fail('Core account ID missing.','CORE_IDENTITY_MISMATCH',503);
  const id=randomUUID(),client=await db.connect();
  try{await client.query('BEGIN');await client.query('SELECT id FROM exchange_child_requests WHERE id=$1 AND user_id=$2 FOR UPDATE',[request.id,user.id]);
   const existing=(await client.query('SELECT id FROM exchange_child_accounts WHERE user_id=$1 AND network_id=$2',[user.id,n.id])).rows[0];
   if(!existing)await client.query('INSERT INTO exchange_child_accounts(id,user_id,network_id,core_root_id,core_account_id,account_index,address) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,user.id,n.id,request.core_root_id,String(child.id),index,address]);
   const result={accountId:existing?.id??id,networkId:n.id};await client.query("UPDATE exchange_child_requests SET state='completed',result=$2::jsonb,updated_at=now() WHERE id=$1",[request.id,JSON.stringify(result)]);await client.query('COMMIT');return {id:request.id,state:'completed',...result};
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
 }
 async function metadata(n){if(n.family==='solana')return [{id:n.id+':native',symbol:'SOL',name:'Solana',kind:'native',decimals:9,visible:true,transferSupported:false},{id:n.id+':usdt',symbol:'USDT',name:'Tether USD',kind:'spl',decimals:6,contract:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',visible:true,transferSupported:false}];
  return ((await core.request('GET',prefix(n)+'/assets',{timeoutMs:5000})).items??[]).filter(a=>a.enabled&&a.network_id===n.id&&typeof a.id==='string'&&a.id.startsWith(n.id+':')&&Number.isInteger(a.decimals)&&a.decimals>=0&&a.decimals<=36).map(a=>({id:a.id,symbol:a.symbol,name:a.symbol,kind:a.kind,decimals:a.decimals,contract:a.contract_address??a.master_address??null,visible:true,transferSupported:false}));
 }
 const adapter={
  assertNetworkSelection:network,
  networkCatalog:async()=>({items:supported.map(id=>({...network(id),runtimeAvailable:!!roots[id],rootConfigured:!!roots[id],withdrawalsEnabled:false})),currentNetworkId:supported.find(id=>roots[id])??supported[0]}),
  overview:async(user,id)=>{const n=network(id);return {roots:roots[n.id]?[{id:n.id,label:'Existing core HD',state:'active'}]:[],accounts:(await db.query('SELECT * FROM exchange_child_accounts WHERE user_id=$1 AND network_id=$2',[user.id,n.id])).rows.map(mapped),executionEnabled:!!roots[n.id]};},
  createRoot:async()=>{throw fail('Exchange does not create HD wallets.','HD_CREATION_NOT_SUPPORTED',409)},
  async createAccount(user,rootId,input,grant){
   const n=network(input.networkId);if(rootId!==n.id||!roots[n.id])throw fail('Select the existing core HD first.','CORE_ROOT_NOT_CONFIGURED',409);
   const client=await db.connect();let request;
   try{await client.query('BEGIN');const current=(await client.query('SELECT status,auth_version FROM walwel_users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];if(current?.status!=='active'||String(current.auth_version)!==String(user.auth_version))throw fail('Sign in again.','AUTH_CHANGED',409);
    request=(await client.query('SELECT * FROM exchange_child_requests WHERE user_id=$1 AND network_id=$2',[user.id,n.id])).rows[0];
    if(request){await client.query('COMMIT');return finish(user,request)}
    if(grant!==depositSessionGrant||user.mfa_verified!==true)await auth.consumeMfa(client,user,input.totp);request={id:randomUUID(),user_id:user.id,network_id:n.id,core_root_id:String(roots[n.id])};
    await client.query("INSERT INTO exchange_child_requests(id,user_id,network_id,core_root_id,state) VALUES($1,$2,$3,$4,'requesting')",[request.id,user.id,n.id,request.core_root_id]);await client.query('COMMIT');
   }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
   // Exactly one POST. An uncertain response is never retried or attributed by a guessed index.
   try{const response=await core.request('POST',prefix(n)+'/hd-wallets/'+encodeURIComponent(request.core_root_id)+'/accounts',{body:{count:1},idempotencyKey:request.id});
    let index,operation;
    if(n.family==='solana'){if(String(response.hdWalletId)!==request.core_root_id||response.accounts?.length!==1)throw Error();index=response.accounts[0].accountIndex;operation=null}
    else{if(response.rootId!==request.core_root_id||response.operations?.length!==1)throw Error();index=response.operations[0].accountIndex;operation=response.operations[0].operationId;if(typeof operation!=='string')throw Error()}
    if(!Number.isSafeInteger(index)||index<1)throw Error();
    await db.query("UPDATE exchange_child_requests SET state='processing',account_index=$2,operation_id=$3,updated_at=now() WHERE id=$1",[request.id,index,operation]);
    return finish(user,{...request,state:'processing',account_index:index});
   }catch{await db.query("UPDATE exchange_child_requests SET state=CASE WHEN state='requesting' THEN 'uncertain' ELSE state END,updated_at=now() WHERE id=$1",[request.id]);return {id:request.id,state:'uncertain',code:'CHECK_ORIGINAL_CHILD_REQUEST'}}
  },
  async depositAddress(user,input){
   if(user.status!=='active'||user.mfa_verified!==true)throw fail('Activate Authenticator before requesting a deposit address.','ACTIVATION_REQUIRED',403);
   const n=network(input.networkId);
   const getExisting=async()=>(await db.query('SELECT * FROM exchange_child_accounts WHERE user_id=$1 AND network_id=$2',[user.id,n.id])).rows[0];
   let row=await getExisting();
   if(row)return {state:'completed',networkId:n.id,account:mapped(row)};
   const operation=await adapter.createAccount(user,n.id,input,depositSessionGrant);
   if(operation.state==='completed')row=await getExisting();
   return {...operation,networkId:n.id,...(row?{account:mapped(row)}:{})};
  },
  assets:async(user,id)=>({networkId:network(id).id,rootConfigured:!!roots[network(id).id],items:await metadata(network(id))}),
  async accountAssets(user,id,networkId){const row=await owned(user,id,networkId),n=network(row.network_id),items=await metadata(n),deadline=Date.now()+12000;for(let i=0;i<items.length;i+=2)await Promise.all(items.slice(i,i+2).map(async a=>{try{if(Date.now()>deadline)throw Error();
   const response=await core.request('GET',n.family==='solana'?'/wallets/'+row.address+(a.kind==='spl'?'/usdt-balance':'/balance'):prefix(n)+'/accounts/'+encodeURIComponent(row.core_account_id)+'/balance?assetId='+encodeURIComponent(a.id),{timeoutMs:5000});
   const value=n.family==='solana'&&a.kind==='native'?String(response.lamports):response.amountAtomic;
   if(!atomic(value)||n.family==='solana'&&(response.publicKey!==row.address||response.network!=='mainnet-beta'||a.kind==='spl'&&(response.mint!==a.contract||response.decimals!==a.decimals||response.symbol!==a.symbol))||n.family!=='solana'&&(response.networkId!==n.id||response.accountId!==row.core_account_id||response.assetId!==a.id||response.decimals!==a.decimals||response.symbol!==a.symbol))throw Error();
   a.amountAtomic=value;a.amount=decimal(value,a.decimals);
  }catch{a.amountAtomic=null;a.amount=null;a.error='Balance unavailable'}}));return {items,networkId:n.id,accountId:id};},
  action:async(user,id,networkId)=>{const row=(await db.query('SELECT * FROM exchange_child_requests WHERE id=$1 AND user_id=$2',[id,user.id])).rows[0];if(!row||networkId&&row.network_id!==networkId)throw fail('Request not found.','NOT_FOUND',404);return finish(user,row)},
  activity:async(user,id,networkId)=>{await owned(user,id,networkId);return {items:[]}},
  prepare:async()=>{throw fail('Exchange withdrawals are not activated.','EXCHANGE_WITHDRAWALS_DISABLED',409)},
  confirm:async()=>{throw fail('Exchange withdrawals are not activated.','EXCHANGE_WITHDRAWALS_DISABLED',409)},
 };
 return adapter;
}
