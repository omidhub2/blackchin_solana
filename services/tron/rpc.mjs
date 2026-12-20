import {address,hexAddress,sun,transactionId,fail,TRON} from './domain.mjs';
// Read-only adapter. Signing/broadcasting is deliberately absent until the
// isolated durable intent/reconciliation runtime is installed and tested.
export function createTronReader({url,genesisBlockId,apiKey=null,fetchImpl=fetch,timeoutMs=10000,minIntervalMs=apiKey?250:1200}){
 const endpoint=new URL(url);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/'||! /^[a-f0-9]{64}$/.test(genesisBlockId))throw fail('PINNED_TRON_HTTPS_ORIGIN_REQUIRED');
 let identity=null,queue=Promise.resolve(),lastStart=0;
 if(!Number.isSafeInteger(minIntervalMs)||minIntervalMs<0||minIntervalMs>10000)throw fail('INVALID_TRON_POLL_INTERVAL');
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 async function request(target,options){
  const task=queue.then(async()=>{await pause(Math.max(0,lastStart+minIntervalMs-Date.now()));lastStart=Date.now();return fetchImpl(target,options);});
  queue=task.then(()=>{},()=>{});return task;
 }
 async function call(path,body={}){
  if(!/^\/(wallet|walletsolidity)\/[a-z]+$/.test(path))throw fail('INVALID_TRON_READ_PATH');
  const allowed=new Set(['/wallet/getcontract','/wallet/getcontractinfo','/wallet/getblockbynum','/wallet/getnowblock','/wallet/getchainparameters','/wallet/getaccountresource','/wallet/getaccount','/wallet/triggerconstantcontract','/walletsolidity/getblockbynum','/walletsolidity/gettransactioninfobyblocknum','/walletsolidity/getnowblock','/walletsolidity/getaccount','/walletsolidity/gettransactioninfobyid','/walletsolidity/gettransactionbyid','/walletsolidity/triggerconstantcontract']);
  if(!allowed.has(path))throw fail('TRON_READ_OPERATION_REQUIRED');
  let response,result;
  try{
   for(let attempt=0;attempt<3;attempt++){
    response=await request(new URL(path,endpoint),{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'Content-Type':'application/json',...(apiKey?{'TRON-PRO-API-KEY':apiKey}:{})},body:JSON.stringify(body)});result=await response.json();
    if(response.status!==429&&result?.statusCode!==429)break;
    if(attempt===2)throw fail('TRON_RPC_RATE_LIMITED','TRON provider quota exceeded.',503);
    const retry=Number(response.headers?.get('retry-after'));
    await pause(Number.isFinite(retry)&&retry>0?Math.min(15000,retry*1000):5000*(attempt+1));
   }
  }catch(error){if(error.code==='TRON_RPC_RATE_LIMITED')throw error;throw fail('TRON_RPC_UNAVAILABLE','TRON provider unavailable.',503);}
  if(!response.ok||!result||typeof result!=='object'||Array.isArray(result)&&path!=='/walletsolidity/gettransactioninfobyblocknum'||result.Error||result.error||result.result?.result===false)throw fail('TRON_RPC_REJECTED');
  return result;
 }
 async function verifyNetworkIdentity(){
  const genesis=await call('/wallet/getblockbynum',{num:0});
  if(genesis.blockID!==genesisBlockId||Number(genesis.block_header?.raw_data?.number??0)!==0)throw fail('TRON_NETWORK_IDENTITY_MISMATCH');
  identity=Date.now();return true;
 }
 async function verify(){if(identity===null||Date.now()-identity>60000)await verifyNetworkIdentity();}
 async function constant(contract,selector,parameter='',solidified=true){
  await verify();const result=await call((solidified?'/walletsolidity':'/wallet')+'/triggerconstantcontract',{owner_address:address(contract),contract_address:address(contract),function_selector:selector,parameter,visible:true});
  const raw=result.constant_result?.[0];if(typeof raw!=='string'||! /^[a-f0-9]*$/i.test(raw)||raw.length%64)throw fail('INVALID_TRC20_RESULT');return raw;
 }
 return Object.freeze({networkId:TRON.id,family:TRON.family,verifyNetworkIdentity,ensureNetworkIdentity:verify,call,
  async finalizedHeight(){await verify();const row=await call('/walletsolidity/getnowblock');return sun(row.block_header?.raw_data?.number);},
  async balance(owner,asset={kind:'native'},solidified=true){
   await verify();address(owner);
   if(asset.network_id&&asset.network_id!==TRON.id||asset.id&&!asset.id.startsWith(TRON.id+':'))throw fail('TRON_ASSET_NETWORK_MISMATCH');
   if(asset.kind==='native'){const row=await call((solidified?'/walletsolidity':'/wallet')+'/getaccount',{address:owner,visible:true});return {amountAtomic:sun(row.balance??0),activated:typeof row.address==='string'};}
   if(asset.kind!=='trc20')throw fail('TRON_ASSET_KIND_REQUIRED');
   const raw=await constant(asset.contract_address,'balanceOf(address)',hexAddress(owner).slice(2).padStart(64,'0'),solidified);
   if(raw.length!==64)throw fail('INVALID_TRC20_BALANCE');return {amountAtomic:BigInt('0x'+raw).toString()};
  },
  async tokenDecimals(contract){const raw=await constant(contract,'decimals()');if(raw.length!==64||BigInt('0x'+raw)>36n)throw fail('INVALID_TRC20_DECIMALS');return Number(BigInt('0x'+raw));},
  async resources(owner){await verify();return call('/wallet/getaccountresource',{address:address(owner),visible:true});},
  async resourcePrices(){await verify();const row=await call('/wallet/getchainparameters');const values=new Map((row.chainParameter??[]).map(r=>[r.key,r.value]));const result={};for(const key of ['getEnergyFee','getTransactionFee','getCreateAccountFee','getCreateNewAccountFeeInSystemContract']){if(!values.has(key))throw fail('TRON_CHAIN_PARAMETER_MISSING');result[key]=sun(values.get(key));}return result;},
  async transactionStatus(hash){
   await verify();transactionId(hash);const [tx,info]=await Promise.all([call('/walletsolidity/gettransactionbyid',{value:hash}),call('/walletsolidity/gettransactioninfobyid',{value:hash})]);
   if(!tx.txID&&!info.id)return {status:'unknown',txId:hash};
   if(tx.txID!==hash||info.id!==hash||!Number.isSafeInteger(info.blockNumber))return {status:'under_review',txId:hash};
   if(!Array.isArray(tx.ret)||tx.ret.length!==1||typeof tx.ret[0].contractRet!=='string'||!tx.ret[0].contractRet||info.receipt?.result&&info.receipt.result!==tx.ret[0].contractRet)return {status:'under_review',txId:hash};
   const success=Array.isArray(tx.ret)&&tx.ret.length>0&&tx.ret.every(row=>row.contractRet==='SUCCESS')&&(!info.receipt?.result||info.receipt.result==='SUCCESS');
   return {status:success?'completed':'failed',txId:hash,blockNumber:sun(info.blockNumber),feeSun:sun(info.fee??0),solidified:true};
  }
 });
}
