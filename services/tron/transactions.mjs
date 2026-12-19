import {TronWeb,utils} from 'tronweb';
import {address,hexAddress,sun,transactionId,fail} from './domain.mjs';
export const GENESIS='00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc';
const exact=(object,keys)=>object&&typeof object==='object'&&!Array.isArray(object)&&Object.keys(object).every(key=>keys.includes(key));
const integer=value=>{sun(value);return BigInt(value);};
function safeNumber(value){const n=integer(value);if(n>BigInt(Number.MAX_SAFE_INTEGER))throw fail('TRON_SAFE_INTEGER_LIMIT');return Number(n);}
export function transferData(to,atomic){
 address(to);const amount=integer(atomic);if(amount<=0n||amount>=2n**256n)throw fail('INVALID_TRANSFER_AMOUNT');
 return 'a9059cbb'+hexAddress(to).slice(2).padStart(64,'0')+amount.toString(16).padStart(64,'0');
}
export function serializeTransaction(raw){
 const tx={visible:false,raw_data:raw};const pb=utils.transaction.txJsonToPb(tx);
 return {...tx,raw_data_hex:utils.transaction.txPbToRawDataHex(pb).toLowerCase(),txID:utils.transaction.txPbToTxID(pb).replace(/^0x/,'').toLowerCase()};
}
export function buildTransfer({from,to,asset,amountAtomic,block,expiresAt,feeLimitSun='0',now=Date.now()}){
 address(from);address(to);if(from===to)throw fail('SELF_TRANSFER_REJECTED');
 const blockId=transactionId(block?.blockID),header=block.block_header?.raw_data;
 if(!Number.isSafeInteger(header?.number)||!Number.isSafeInteger(header?.timestamp)||Math.abs(now-header.timestamp)>120000||BigInt('0x'+blockId.slice(0,16))!==BigInt(header.number))throw fail('TRON_HEAD_REQUIRED');
 if(!Number.isSafeInteger(expiresAt)||expiresAt<now+30000||expiresAt>now+1200000)throw fail('INVALID_TRANSACTION_EXPIRY');
 let type,value;
 if(asset.kind==='native'){type='TransferContract';value={owner_address:hexAddress(from),to_address:hexAddress(to),amount:safeNumber(amountAtomic)};if(value.amount<=0)throw fail('INVALID_TRANSFER_AMOUNT');}
 else if(asset.kind==='trc20'){type='TriggerSmartContract';value={owner_address:hexAddress(from),contract_address:hexAddress(asset.contract_address),data:transferData(to,amountAtomic)};}
 else throw fail('TRON_ASSET_KIND_REQUIRED');
 const raw={contract:[{parameter:{value,type_url:'type.googleapis.com/protocol.'+type},type}],ref_block_bytes:blockId.slice(12,16),ref_block_hash:blockId.slice(16,32),timestamp:header.timestamp,expiration:expiresAt};
 if(asset.kind==='trc20'){raw.fee_limit=safeNumber(feeLimitSun);if(raw.fee_limit<=0)throw fail('POSITIVE_ENERGY_FEE_LIMIT_REQUIRED');}
 return serializeTransaction(raw);
}
export function validateTransaction(tx,context,{signed=false,now=Date.now(),checkExpiry=true}={}){
 if(context.networkId!=='tron-mainnet'||context.genesisBlockId!==GENESIS||!exact(tx,['visible','raw_data','raw_data_hex','txID','signature'])||tx.visible!==false)throw fail('TRON_INTENT_MISMATCH');
 const raw=tx.raw_data;
 if(!exact(raw,['contract','ref_block_bytes','ref_block_hash','timestamp','expiration','fee_limit'])||raw.contract?.length!==1||!Number.isSafeInteger(raw.timestamp)||!Number.isSafeInteger(raw.expiration)||raw.expiration!==context.transactionExpiresAt||raw.expiration<=raw.timestamp||raw.expiration-raw.timestamp>1200000||! /^[a-f0-9]{4}$/.test(raw.ref_block_bytes)||! /^[a-f0-9]{16}$/.test(raw.ref_block_hash))throw fail('TRON_INTENT_MISMATCH');
 if(checkExpiry&&raw.expiration<=now+5000)throw fail('TRON_TRANSACTION_EXPIRED');
 const entry=raw.contract[0],value=entry?.parameter?.value;
 if(!exact(entry,['parameter','type'])||!exact(entry.parameter,['value','type_url'])||entry.parameter.type_url!=='type.googleapis.com/protocol.'+entry.type||value?.owner_address!==hexAddress(context.from))throw fail('TRON_INTENT_MISMATCH');
 if(context.asset.kind==='native'){
  if(entry.type!=='TransferContract'||!exact(value,['owner_address','to_address','amount'])||value.to_address!==hexAddress(context.to)||sun(value.amount)!==context.amountAtomic||raw.fee_limit!==undefined)throw fail('TRON_INTENT_MISMATCH');
 }else if(context.asset.kind==='trc20'){
  if(entry.type!=='TriggerSmartContract'||!exact(value,['owner_address','contract_address','data'])||value.contract_address!==hexAddress(context.asset.contract_address)||value.data!==transferData(context.to,context.amountAtomic)||!Number.isSafeInteger(raw.fee_limit)||raw.fee_limit<=0||sun(raw.fee_limit)!==context.energyFeeLimitSun||BigInt(raw.fee_limit)>integer(context.maxFeeSun))throw fail('TRON_INTENT_MISMATCH');
 }else throw fail('TRON_ASSET_KIND_REQUIRED');
 const canonical=serializeTransaction(raw);
 if(canonical.raw_data_hex!==tx.raw_data_hex||canonical.txID!==tx.txID||context.txId!==tx.txID)throw fail('TRON_SERIALIZATION_MISMATCH');
 if(signed){
  if(!Array.isArray(tx.signature)||tx.signature.length!==1||! /^[a-f0-9]{130}$/i.test(tx.signature[0]))throw fail('TRON_SIGNATURE_REQUIRED');
  let signer;try{signer=utils.crypto.ecRecover(tx.txID,tx.signature[0]);}catch{throw fail('TRON_SIGNATURE_REJECTED');}
  if(signer.toLowerCase()!==hexAddress(context.from))throw fail('TRON_SIGNATURE_REJECTED');
 }else if(tx.signature?.length)throw fail('EXPECTED_UNSIGNED_TRON_TRANSACTION');
 return tx;
}
export async function signTransfer(tx,context,privateKey,{now=Date.now()}={}){
 validateTransaction(tx,context,{now});
 const key=typeof privateKey==='string'?privateKey.replace(/^0x/,''):'';
 if(!/^[a-f0-9]{64}$/i.test(key)||TronWeb.address.fromPrivateKey(key)!==address(context.from))throw fail('TRON_SIGNER_ADDRESS_MISMATCH');
 const offline=new TronWeb({fullHost:'https://offline.invalid'});
 const result=await offline.trx.sign(structuredClone(tx),key);
 validateTransaction(result,context,{signed:true,now});return result;
}
export function assertSignedIntent(serialized,context){
 let tx;try{tx=JSON.parse(serialized);}catch{throw fail('INVALID_TRON_TRANSACTION');}
 const signed=Array.isArray(tx.signature)&&tx.signature.length>0;
 validateTransaction(tx,context,{signed,checkExpiry:false});
 return {serialized:JSON.stringify(tx),hash:tx.txID,from:context.from,isSigned:()=>signed};
}
// Conservative bound: do not assume delegated/staked resources remain available
// between estimation and signing. Exact resource consumption is recorded from receipts.
export function feeBudget({tx,energyRequired='0',prices,recipientActivated=true,maxFeeSun}){
 const bytes=BigInt(tx.raw_data_hex.length/2+96);
 const bandwidth=bytes*integer(prices.getTransactionFee);
 const energy=(integer(energyRequired)*120n+99n)/100n*integer(prices.getEnergyFee);
 const activation=recipientActivated?0n:integer(prices.getCreateAccountFee)+integer(prices.getCreateNewAccountFeeInSystemContract);
 const total=bandwidth+energy+activation;
 if(total>integer(maxFeeSun))throw fail('TRON_FEE_CEILING_EXCEEDED');
 return {maxFeeSun:total.toString(),energyFeeSun:energy.toString(),bandwidthFeeSun:bandwidth.toString(),activationFeeSun:activation.toString(),conservative:true};
}
