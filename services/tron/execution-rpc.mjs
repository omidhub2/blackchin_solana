import {Interface,keccak256,decodeBytes32String} from 'ethers';
import {TronWeb} from 'tronweb';
import {createTronReader} from './rpc.mjs';
import {address,hexAddress,sun,fail,amount} from './domain.mjs';
import {buildTransfer,validateTransaction,feeBudget,GENESIS} from './transactions.mjs';
const ABI=new Interface(['function name() view returns(string)','function symbol() view returns(string)','function decimals() view returns(uint8)']);
export const TRANSFER_TOPIC='ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export function createTronRpc({url,genesisBlockId,apiKey=null,fetchImpl=fetch,maxFeeSun='1000000000',now=()=>Date.now()}){
 if(genesisBlockId!==GENESIS)throw fail('TRON_MAINNET_GENESIS_REQUIRED');
 const reader=createTronReader({url,genesisBlockId,apiKey,fetchImpl});
 async function constant(contract,selector,owner=contract,parameter=''){
  await reader.ensureNetworkIdentity();
  return reader.call('/wallet/triggerconstantcontract',{owner_address:address(owner),contract_address:address(contract),function_selector:selector,parameter,visible:true});
 }
 async function verifyToken(contract,decimals){
  address(contract);await reader.ensureNetworkIdentity();
  const meta=await reader.call('/wallet/getcontract',{value:contract,visible:true});
  if(meta.contract_address!==undefined&&meta.contract_address!==contract)throw fail('TOKEN_CONTRACT_ADDRESS_MISMATCH');
  let code=meta.bytecode;
  if(code===undefined||code===''){
   // CREATE/CREATE2 contracts do not retain deployment bytecode. Bind their
   // real runtime code and address without changing existing token hashes.
   const info=await reader.call('/wallet/getcontractinfo',{value:contract,visible:true});
   if(info.smart_contract?.contract_address!==contract)throw fail('TOKEN_CONTRACT_ADDRESS_MISMATCH');
   code=info.runtimecode;
  }
  if(typeof code!=='string'||! /^(?:[a-f0-9]{2})+$/i.test(code))throw fail('TOKEN_CONTRACT_NOT_FOUND');
  if(await reader.tokenDecimals(contract)!==decimals)throw fail('TOKEN_DECIMALS_MISMATCH');
  return {contract,decimals,codeHash:keccak256('0x'+code)};
 }
 async function getBalance(owner,asset){return (await reader.balance(owner,asset,false)).amountAtomic;}
 async function inspectToken(contract){
  const decimals=await reader.tokenDecimals(contract),verified=await verifyToken(contract,decimals);
  const read=async name=>{const row=await constant(contract,name+'()'),raw='0x'+row.constant_result?.[0];try{return ABI.decodeFunctionResult(name,raw)[0];}catch{if(/^0x[a-f0-9]{64}$/i.test(raw))return decodeBytes32String(raw);throw fail('TOKEN_METADATA_UNAVAILABLE');}};
  const name=await read('name'),symbol=await read('symbol');
  if(typeof name!=='string'||!name.trim()||name.length>120||/[\u0000-\u001f\u007f]/.test(name)||typeof symbol!=='string'||! /^[A-Za-z0-9._-]{1,16}$/.test(symbol))throw fail('INVALID_TOKEN_METADATA');
  return {...verified,name:name.trim(),symbol,networkId:'tron-mainnet',chainId:'Mainnet'};
 }
 async function estimate({from,to,asset,amountAtomic}){
  address(from);address(to);amount(amountAtomic);await reader.ensureNetworkIdentity();
  if(asset.kind==='trc20'){const token=await verifyToken(asset.contract_address,asset.decimals);if(token.codeHash!==asset.code_hash)throw fail('TOKEN_IDENTITY_CHANGED');}
  const [available,native,recipient,block,prices]=await Promise.all([getBalance(from,asset),getBalance(from,{kind:'native'}),reader.balance(to,{kind:'native'},false),reader.call('/wallet/getnowblock'),reader.resourcePrices()]);
  if(BigInt(available)<BigInt(amountAtomic))throw fail('INSUFFICIENT_BALANCE');
  let energyRequired='0',energyFeeLimitSun='0';
  if(asset.kind==='trc20'){
   const parameter=hexAddress(to).slice(2).padStart(64,'0')+BigInt(amountAtomic).toString(16).padStart(64,'0');
   const simulation=await constant(asset.contract_address,'transfer(address,uint256)',from,parameter);
   if(simulation.result?.result!==true||!Number.isSafeInteger(simulation.energy_used)||simulation.energy_used<=0)throw fail('TRC20_ENERGY_ESTIMATE_UNAVAILABLE');
   const output=simulation.constant_result?.[0];if(output&&BigInt('0x'+output)===0n)throw fail('TRC20_TRANSFER_REJECTED');
   energyRequired=String(simulation.energy_used);energyFeeLimitSun=(((BigInt(energyRequired)*120n+99n)/100n)*BigInt(prices.getEnergyFee)).toString();
  }
  const transactionExpiresAt=now()+1020000;
  const tx=buildTransfer({from,to,asset,amountAtomic,block,expiresAt:transactionExpiresAt,feeLimitSun:energyFeeLimitSun,now:now()});
  const budget=feeBudget({tx,energyRequired,prices,recipientActivated:asset.kind==='trc20'||recipient.activated,maxFeeSun});
  if(BigInt(native)<BigInt(budget.maxFeeSun)+(asset.kind==='native'?BigInt(amountAtomic):0n))throw fail('INSUFFICIENT_BALANCE','Insufficient TRX for amount, resources or account activation.',400);
  return {unsigned:JSON.stringify(tx),unsignedHash:tx.txID,nonce:0,transactionExpiresAt,energyFeeLimitSun,energyRequired,bandwidthBytes:tx.raw_data_hex.length/2+96,maxFeeAtomic:budget.maxFeeSun,availableAtomic:available,nativeAvailableAtomic:native,recipientActivated:recipient.activated,resourceBudget:budget};
 }
 async function receipt(hash,context){
  await reader.ensureNetworkIdentity();
  const [tx,info]=await Promise.all([reader.call('/walletsolidity/gettransactionbyid',{value:hash}),reader.call('/walletsolidity/gettransactioninfobyid',{value:hash})]);
  if(!tx.txID&&!info.id)return null;
  if(tx.txID!==hash||info.id!==hash||!Number.isSafeInteger(info.blockNumber))throw fail('TRON_RECEIPT_INCOMPLETE');
  const block=await reader.call('/walletsolidity/getblockbynum',{num:info.blockNumber});
  if(block.block_header?.raw_data?.number!==info.blockNumber||!block.transactions?.some(row=>row.txID===hash))throw fail('RECEIPT_CHAIN_MISMATCH');
  validateTransaction({visible:false,raw_data:tx.raw_data,raw_data_hex:tx.raw_data_hex,txID:tx.txID,signature:tx.signature},context,{signed:true,checkExpiry:false});
  if(!Array.isArray(tx.ret)||tx.ret.length!==1||typeof tx.ret[0].contractRet!=='string'||!tx.ret[0].contractRet||info.receipt?.result&&info.receipt.result!==tx.ret[0].contractRet)throw fail('TRON_RECEIPT_INCOMPLETE');
  const completed=tx.ret[0].contractRet==='SUCCESS';
  if(completed&&context.asset.kind==='trc20'){
   const from=hexAddress(context.from).slice(2),to=hexAddress(context.to).slice(2),contract=hexAddress(context.asset.contract_address).slice(2);
   if(!info.log?.some(log=>log.address?.toLowerCase()===contract&&log.topics?.[0]===TRANSFER_TOPIC&&log.topics[1]?.slice(-40).toLowerCase()===from&&log.topics[2]?.slice(-40).toLowerCase()===to&&/^0*[a-f0-9]+$/i.test(log.data??'')&&BigInt('0x'+log.data).toString()===context.amountAtomic))throw fail('TOKEN_TRANSFER_EVIDENCE_MISSING');
  }
  return {completed,feeSun:sun(info.fee??0),blockNumber:String(info.blockNumber),blockId:block.blockID,transaction:tx,info};
 }
 return {...reader,getBalance,getBalanceInfo:(owner,asset)=>reader.balance(owner,asset,false),verifyToken,inspectToken,estimate,receipt,
  async probeTokenLogs(){await reader.ensureNetworkIdentity();const height=await reader.finalizedHeight();const info=await reader.call('/walletsolidity/gettransactioninfobyblocknum',{num:Number(height)});if(!Array.isArray(info))throw fail('TOKEN_LOG_SUPPORT_REQUIRED');return true;},
  async preflight(context){
   validateTransaction(JSON.parse(context.unsigned),context,{now:now()});
   const current=await estimate({from:context.from,to:context.to,asset:context.asset,amountAtomic:context.amountAtomic});
   if(BigInt(current.maxFeeAtomic)>BigInt(context.maxFeeAtomic)||BigInt(current.energyFeeLimitSun)>BigInt(context.energyFeeLimitSun))throw fail('NETWORK_FEE_LIMIT_EXCEEDED');
  },
  async broadcast(serialized,context){
   const tx=JSON.parse(serialized);validateTransaction(tx,context,{signed:true,now:now()});await reader.verifyNetworkIdentity();
   let response,result;
   try{response=await fetchImpl(new URL('/wallet/broadcasttransaction',url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json',...(apiKey?{'TRON-PRO-API-KEY':apiKey}:{})},body:JSON.stringify(tx)});result=await response.json();}catch{throw fail('TRON_BROADCAST_UNKNOWN');}
   if(!response.ok||result.result!==true||result.txid&&result.txid!==tx.txID)throw fail('TRON_BROADCAST_UNKNOWN');return tx.txID;
  }
 };
}
