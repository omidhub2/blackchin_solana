import {Cell,loadTransaction,beginCell,storeMessage} from '@ton/core';
import {address,atomic,fail} from './domain.mjs';
import {externalMessageHash} from './wallet.mjs';

export function hashHex(value){
  if(typeof value==='string'&&/^[0-9a-f]{64}$/i.test(value))return value.toLowerCase();
  if(typeof value!=='string'||! /^[A-Za-z0-9+/_-]{43}=?$/.test(value))throw fail('TON_HASH_INVALID');
  const buffer=Buffer.from(value,'base64');if(buffer.length!==32)throw fail('TON_HASH_INVALID');return buffer.toString('hex');
}
export const messageHash=message=>beginCell().store(storeMessage(message,{forceRef:true})).endCell().hash().toString('hex');
export async function verifiedRecord(rpc,indexed,head){
  if(indexed?.emulated===true||!Number.isSafeInteger(indexed?.mc_block_seqno)||indexed.mc_block_seqno<1||indexed.mc_block_seqno>head)throw fail('TON_TRANSACTION_NOT_FINALIZED');
  const owner=address(indexed.account),hash=hashHex(indexed.hash),lt=indexed.lt;
  if(typeof lt!=='string'||! /^[1-9][0-9]{0,19}$/.test(lt))throw fail('TON_LOGICAL_TIME_INVALID');
  const rows=await rpc.transactions(owner,{limit:1,lt,hash:Buffer.from(hash,'hex').toString('base64')});
  if(rows.length!==1||rows[0].transaction_id?.lt!==lt||hashHex(rows[0].transaction_id?.hash)!==hash)throw fail('TON_ARCHIVE_TRANSACTION_MISMATCH');
  let tx;try{tx=loadTransaction(Cell.fromBase64(rows[0].data).beginParse());}catch{throw fail('TON_TRANSACTION_BOC_INVALID');}
  if(tx.hash().toString('hex')!==hash||tx.lt.toString()!==lt||tx.address!==BigInt('0x'+owner.slice(2)))throw fail('TON_TRANSACTION_BOC_MISMATCH');
  return {tx,indexed,owner,hash,lt,mcSeqno:indexed.mc_block_seqno,previousLt:tx.prevTransactionLt.toString(),previousHash:tx.prevTransactionHash.toString(16).padStart(64,'0')};
}
export function nativeCredit(record,owner){
  const msg=record.tx.inMessage,desc=record.tx.description;
  if(msg?.info.type!=='internal'||msg.info.bounced||msg.info.dest.toRawString()!==address(owner)||desc.type!=='generic'||!desc.creditPhase||desc.bouncePhase||desc.destroyed)return null;
  const credited=desc.creditPhase.credit.coins;
  if(credited<=0n)return null;
  return {amountAtomic:credited.toString(),grossAmountAtomic:msg.info.value.coins.toString(),from:msg.info.src.toRawString(),messageHash:messageHash(msg)};
}
export async function jettonCredit(rpc,record,{owner,master,wallet}){
  const msg=record.tx.inMessage,desc=record.tx.description;
  if(msg?.info.type!=='internal'||msg.info.bounced||msg.info.dest.toRawString()!==address(wallet)||desc.type!=='generic'||desc.aborted||desc.computePhase.type!=='vm'||!desc.computePhase.success||desc.actionPhase&&!desc.actionPhase.success)return null;
  const slice=msg.body.beginParse();if(slice.remainingBits<32||slice.loadUint(32)!==0x178d4519)return null;
  let queryId,amount,from;
  try{queryId=slice.loadUintBig(64).toString();amount=slice.loadCoins().toString();from=address(slice.loadAddress().toRawString());atomic(amount);}catch{throw fail('JETTON_TRANSFER_BODY_INVALID');}
  if(await rpc.walletAddressFor(master,from)!==msg.info.src.toRawString())throw fail('JETTON_TRANSFER_SOURCE_MISMATCH');
  const actual=await rpc.jettonWallet(master,owner);if(actual.address!==address(wallet)||!actual.verified)throw fail('JETTON_WALLET_IDENTITY_MISMATCH');
  return {amountAtomic:amount,queryId,from,messageHash:messageHash(msg)};
}

export function createReconciler({rpc,db=null}){
  return async({context,messageHash:rawMessageHash,normalizedMessageHash})=>{
    const sourceAccountId=context.feeSponsor?.accountId??context.accountId;
    const trace=await rpc.trace(normalizedMessageHash);
    if(!trace){
      if(db){const cursor=(await db.query("SELECT * FROM ton_scanner_cursors WHERE network_id='ton-mainnet' AND account_id=$1 AND asset_id='ton-mainnet:native' AND status='running' AND caught_up=true",[sourceAccountId])).rows[0];
        if(cursor&&Number(cursor.verified_head_time)>context.validUntil+60){const seen=(await db.query("SELECT transaction_hash FROM ton_seen_transactions WHERE network_id='ton-mainnet' AND account_id=$1 AND normalized_external_hash=ANY($2::text[])",[sourceAccountId,[normalizedMessageHash,rawMessageHash]])).rows;
          if(!seen.length)return {status:'failed',errorCode:'TON_SIGNED_MESSAGE_EXPIRED_WITHOUT_INCLUSION',finalized:true,complete:true,absenceProven:true,normalizedMessageHash,verifiedHeadSeqno:Number(cursor.verified_head_seqno),verifiedHeadTime:Number(cursor.verified_head_time)};
        }
      }return {status:'processing'};
    }
    if(![normalizedMessageHash,rawMessageHash].includes(hashHex(trace.external_hash)))throw fail('TON_TRACE_IDENTITY_MISMATCH');
    if(trace.is_incomplete===true||trace.trace_info?.trace_state!=='complete'||trace.trace_info.pending_messages!==0)return {status:'processing'};
    const indexed=Object.values(trace.transactions??{});
    if(!indexed.length||indexed.length>100)throw fail('TON_TRACE_SIZE_INVALID');
    const head=(await rpc.head()).last.seqno;
    if(indexed.some(row=>!Number.isSafeInteger(row.mc_block_seqno)||row.mc_block_seqno>head))return {status:'processing'};
    const records=[];for(const row of indexed)records.push(await verifiedRecord(rpc,row,head));
    const root=records.find(row=>row.owner===(context.feeSponsor?.from??context.from)&&row.tx.inMessage?.info.type==='external-in'&&externalMessageHash(row.tx.inMessage)===normalizedMessageHash);
    if(!root)throw fail('TON_TRACE_SOURCE_MISMATCH');
    const evidence={finalized:true,complete:true,traceId:trace.trace_id,transactionHash:root.hash,masterchainSeqno:Math.max(...records.map(row=>row.mcSeqno)),totalFeeAtomic:records.reduce((sum,row)=>sum+row.tx.totalFees.coins,0n).toString()};
    const desc=root.tx.description;
    if(desc.type!=='generic')return {status:'under_review'};
    if(desc.aborted||desc.actionPhase&&!desc.actionPhase.success||desc.actionPhase?.skippedActions>0)return {status:'failed',errorCode:'TON_SOURCE_EXECUTION_FAILED',...evidence};
    if(context.feeSponsor){
      const relays=[...root.tx.outMessages.values()].filter(msg=>msg.info.type==='internal'&&msg.info.dest.toRawString()===context.from&&msg.info.value.coins.toString()===context.feeSponsor.amountAtomic);
      if(relays.length!==1)return {status:'under_review',errorCode:'TON_SPONSOR_MESSAGE_MISMATCH'};
      const child=records.find(row=>row.owner===context.from&&row.tx.inMessage?.info.type==='internal'&&messageHash(row.tx.inMessage)===messageHash(relays[0]));
      if(!child)return {status:'under_review',errorCode:'TON_SPONSOR_CHILD_EVIDENCE_MISSING'};
      const childDescription=child.tx.description;
      if(childDescription.type!=='generic'||childDescription.aborted||childDescription.computePhase?.success!==true||
          childDescription.actionPhase&&!childDescription.actionPhase.success)return {status:'failed',errorCode:'TON_SPONSORED_CHILD_FAILED',...evidence};
    }
    if(context.asset.kind==='native'){
      const sent=[...root.tx.outMessages.values()].filter(msg=>msg.info.type==='internal'&&msg.info.dest.toRawString()===context.to&&msg.info.value.coins.toString()===context.amountAtomic);
      if(sent.length!==1)return {status:'under_review'};
      for(const row of records){const credit=nativeCredit(row,context.to);if(credit?.from===context.from&&credit.messageHash===messageHash(sent[0]))return {status:'confirmed',amountAtomic:context.amountAtomic,...evidence};}
      if(records.some(row=>row.owner===context.to&&row.tx.inMessage?.info.type==='internal'&&messageHash(row.tx.inMessage)===messageHash(sent[0])&&row.tx.description.type==='generic'&&row.tx.description.bouncePhase))return {status:'failed',errorCode:'TON_RECIPIENT_EXECUTION_FAILED',...evidence};
    }else{
      const target=await rpc.walletAddressFor(context.asset.master_address,context.to);
      for(const row of records)if(row.owner===target){const credit=await jettonCredit(rpc,row,{owner:context.to,master:context.asset.master_address,wallet:target});if(credit?.from===context.from&&credit.queryId===context.queryId&&credit.amountAtomic===context.amountAtomic)return {status:'confirmed',amountAtomic:credit.amountAtomic,...evidence};}
      if(records.some(row=>row.owner===context.jettonWallet&&row.tx.description.type==='generic'&&(row.tx.description.aborted||row.tx.description.actionPhase&&!row.tx.description.actionPhase.success)))return {status:'failed',errorCode:'JETTON_SOURCE_EXECUTION_FAILED',...evidence};
    }
    // Complete traces with a bounced recipient are terminal failures. Anything
    // ambiguous retains its lock and evidence rather than asserting success.
    if(records.some(row=>row.tx.inMessage?.info.type==='internal'&&row.tx.inMessage.info.bounced))return {status:'failed',errorCode:'TON_RECIPIENT_BOUNCED',...evidence};
    return {status:'under_review',errorCode:'TON_RECIPIENT_EVIDENCE_INCOMPLETE'};
  };
}
