import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Address,beginCell,Dictionary,internal,storeTransaction,loadMessage,Cell} from '@ton/core';
import {MessageValue} from '@ton/core/dist/types/Message.js';
import {createTonScanner} from '../scanner.mjs';
import {createReconciler,verifiedRecord} from '../chain-evidence.mjs';
import {walletAddress,signIntent} from '../wallet.mjs';

const address=n=>new Address(0,Buffer.alloc(32,n));
function transaction(owner,lt,previousLt,previousHash,inMessage,out=[],vm=false){
 const description={type:'generic',creditFirst:true,creditPhase:inMessage?.info.type==='internal'?{credit:{coins:inMessage.info.value.coins}}:null,computePhase:vm?{type:'vm',success:true,messageStateUsed:false,accountActivated:false,gasFees:0n,gasUsed:10n,gasLimit:100n,mode:0,exitCode:0,vmSteps:1,vmInitStateHash:0n,vmFinalStateHash:0n}:{type:'skipped',reason:'no-state'},aborted:!vm,destroyed:false};
 const outMessages=Dictionary.empty(Dictionary.Keys.Uint(15),MessageValue);out.forEach((value,i)=>outMessages.set(i,value));
 const tx={address:BigInt('0x'+owner.hash.toString('hex')),lt:BigInt(lt),prevTransactionHash:BigInt('0x'+previousHash),prevTransactionLt:BigInt(previousLt),now:1800000000,outMessagesCount:out.length,oldStatus:'uninitialized',endStatus:'uninitialized',inMessage,outMessages,totalFees:{coins:0n},stateUpdate:{oldHash:Buffer.alloc(32),newHash:Buffer.alloc(32)},description};
 const cell=beginCell().store(storeTransaction(tx)).endCell(),hash=cell.hash().toString('hex');
 return {hash,indexed:{account:owner.toRawString(),hash,lt:String(lt),mc_block_seqno:50,emulated:false},raw:{data:cell.toBoc().toString('base64'),transaction_id:{lt:String(lt),hash:cell.hash().toString('base64')}}};
}
function transfer(from,to,value='1000'){const msg=internal({to,value:BigInt(value),bounce:false});return {...msg,info:{...msg.info,src:from,bounced:false,createdLt:50n,createdAt:1800000000,ihrFee:0n,forwardFee:0n}};}
const zero='0'.repeat(64);
test('TON scanner verifies archive BOCs, credits an undeployed native wallet once, and quarantines history gaps without advancing',async()=>{
 const pg=new PGlite(),db={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
 try{
  await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
  const root=randomUUID(),account=randomUUID(),owner=address(1),initial=transaction(owner,100,0,zero,transfer(address(2),owner));let next=null;
  await pg.query("INSERT INTO ton_assets(network_id,id,symbol,name,kind,decimals,enabled) VALUES('ton-mainnet','ton-mainnet:native','GRAM','Native','native',9,true)");
  await pg.query("INSERT INTO ton_roots(network_id,tenant_id,id,label,kind,status) VALUES('ton-mainnet','1',$1,'Test','hd','active')",[root]);
  await pg.query("INSERT INTO ton_accounts(network_id,tenant_id,root_id,id,account_index,address,wallet_version) VALUES('ton-mainnet','1',$1,$2,0,$3,'v5r1')",[root,account,owner.toRawString()]);
  const rpc={finalizedAnchor:async()=>({seqno:60,time:1800000100}),indexedHead:async()=>60,indexedTransactions:async(_owner,{afterLt})=>afterLt==='0'?[initial.indexed]:next?[next.indexed]:[],transactions:async(_owner,{lt})=>[lt==='100'?initial.raw:next.raw],accountInfo:async()=>({last_transaction_id:(next??initial).raw.transaction_id})};
  const scanner=createTonScanner({db,rpc});await scanner.run();await scanner.run();
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM ton_deposits')).rows[0].n,1);
  assert.equal((await pg.query('SELECT amount_atomic::text FROM ton_deposits')).rows[0].amount_atomic,'1000');
  assert.equal((await pg.query('SELECT logical_time::text,caught_up FROM ton_scanner_cursors')).rows[0].caught_up,true);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM ton_webhook_outbox WHERE event_type='deposit.confirmed'")).rows[0].n,1);
  await assert.rejects(verifiedRecord(rpc,{...initial.indexed,hash:'ab'.repeat(32)},60),{code:'TON_ARCHIVE_TRANSACTION_MISMATCH'});
  next=transaction(owner,200,50,zero,transfer(address(2),owner));await assert.rejects(scanner.run(),{code:'TON_ACCOUNT_HISTORY_GAP'});
  const cursor=(await pg.query('SELECT status,logical_time::text FROM ton_scanner_cursors')).rows[0];assert.equal(cursor.status,'quarantined');assert.equal(cursor.logical_time,'100');
 }finally{await pg.close();}
});

test('TON finality follows the normalized message through sender and recipient transactions; an incomplete trace is never successful',async()=>{
 const seed=Buffer.alloc(32,7),from=Address.parseRaw(walletAddress(seed,0)),to=Address.parseRaw(walletAddress(seed,1)),now=1800000000000;
 const context={networkId:'ton-mainnet',chainId:'-239',operation:'sign',from:from.toRawString(),to:to.toRawString(),accountIndex:0,sourceState:'uninitialized',recipientState:'uninitialized',seqno:0,validUntil:now/1000+300,amountAtomic:'1000',maxFeeAtomic:'1000000',asset:{kind:'native',id:'ton-mainnet:native'}};
 const signed=signIntent(seed,context,now),external=loadMessage(Cell.fromBase64(signed.signedBoc).beginParse()),message=transfer(from,to);
 const sender=transaction(from,100,0,zero,external,[message],true),receiver=transaction(to,200,0,zero,message);sender.indexed.in_msg={hash_norm:signed.normalizedMessageHash};
 const trace={external_hash:signed.normalizedMessageHash,trace_id:'trace',is_incomplete:false,trace_info:{trace_state:'complete',pending_messages:0},transactions:{[sender.hash]:sender.indexed,[receiver.hash]:receiver.indexed}};
 const rpc={trace:async()=>trace,head:async()=>({last:{seqno:60}}),transactions:async(owner)=>[owner===from.toRawString()?sender.raw:receiver.raw]};
 const reconcile=createReconciler({rpc}),evidence=await reconcile({context,messageHash:signed.messageHash,normalizedMessageHash:signed.normalizedMessageHash});assert.equal(evidence.status,'confirmed');assert.equal(evidence.finalized,true);assert.equal(evidence.transactionHash,sender.hash);
 trace.trace_info.pending_messages=1;assert.equal((await reconcile({context,messageHash:signed.messageHash,normalizedMessageHash:signed.normalizedMessageHash})).status,'processing');
});
