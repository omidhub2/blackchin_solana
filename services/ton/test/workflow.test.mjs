import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createTonEngine} from '../engine.mjs';
import {createNetworkPolicy,valueUsd} from '../network-policy.mjs';
import {createWithdrawalWorker} from '../withdrawals.mjs';
import {createSetupWorker} from '../setup-worker.mjs';
import {walletAddress,signIntent} from '../wallet.mjs';
import {createWalletSetupProof} from '../../tron/security.mjs';

const now=1800000000000,seed=Buffer.alloc(32,7),networkId='ton-mainnet',nativeId=networkId+':native';
async function fixture(){const pg=new PGlite();await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));return {pg,db:{query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})}};}
test('TON queue reserves quota and wallet once, persists before broadcast, and never repeats an uncertain submission',async()=>{
  const {pg,db}=await fixture();
  try{
    const rootId=randomUUID(),accountId=randomUUID(),from=walletAddress(seed,0),to=walletAddress(seed,1);
    await pg.query('INSERT INTO ton_instance(network_id,chain_id,zerostate_root_hash) VALUES($1,$2,$3)',[networkId,'-239','anchor']);
    await pg.query("INSERT INTO ton_assets(network_id,id,symbol,name,kind,decimals,enabled) VALUES($1,$2,'GRAM','Native coin','native',9,true)",[networkId,nativeId]);
    await pg.query("INSERT INTO ton_roots(network_id,tenant_id,id,label,kind,status) VALUES($1,'1',$2,'Test','hd','active')",[networkId,rootId]);
    await pg.query("INSERT INTO ton_accounts(network_id,tenant_id,root_id,id,account_index,address,wallet_version) VALUES($1,'1',$2,$3,0,$4,'v5r1')",[networkId,rootId,accountId,from]);
    await pg.query("INSERT INTO ton_network_policies(network_id,tenant_id,enabled,frozen,max_single_usd_micro,daily_usd_micro,max_fee) VALUES($1,'1',true,false,2000000,3000000,100000000)",[networkId]);
    await pg.query("INSERT INTO ton_destinations(network_id,tenant_id,address,label,status,created_by,approved_by) VALUES($1,'1',$2,'Recipient','active','admin1','admin2')",[networkId,to]);
    const rpc={verifyNetworkIdentity:async()=>({init:{root_hash:'anchor'},last:{seqno:10}})};
    const policy=createNetworkPolicy({quotePrice:async()=>({networkId,assetId:nativeId,source:'test-only',priceE8:'100000000',timestamp:now}),now:()=>now});
    const prepareTransfer=async()=>({seqno:0,sourceState:'uninitialized',recipientState:'uninitialized',maxFeeAtomic:'10000'});
    const engine=createTonEngine({db,rpc,policy,prepareTransfer,executionEnabled:true,withdrawalsEnabled:true,now:()=>now});
    const input={accountId,assetId:nativeId,to,amount:'1'};
    const response=await engine.submit('1','payment-1',input,{kind:'tenant',tenantId:'1'});
    assert.equal(response.status,'awaiting_authority');assert.equal(response.requiresAuthorityApproval,true);
    assert.equal((await engine.submit('1','payment-1',input)).replayed,true);
    await assert.rejects(engine.submit('1','payment-1',{...input,amount:'1.1'}),{code:'IDEMPOTENCY_CONFLICT'});
    await assert.rejects(engine.submit('1','payment-2',input),{code:'WALLET_WITHDRAWAL_IN_PROGRESS'});
    const saved=new Map();let broadcasts=0,reconciliations=0,signatures=0;
    const signer={lookup:async context=>saved.has(context.id)?{status:'completed',result:saved.get(context.id)}:{status:'not_found'},execute:async context=>{signatures++;const result=signIntent(seed,context,now);saved.set(context.id,result);return result;}};
    rpc.broadcast=async()=>{
      broadcasts++;
      const state=(await pg.query('SELECT status,signed_boc,normalized_message_hash FROM ton_withdrawals')).rows[0];
      assert.equal(state.status,'broadcasting');assert.ok(state.signed_boc);assert.match(state.normalized_message_hash,/^[0-9a-f]{64}$/);
      throw Error('Simulated connection loss AFTER provider may have accepted the BOC');
    };
    const worker=createWithdrawalWorker({db,signer,authority:{enqueue:async()=>{},grant:async()=>({status:'approved',capability:{}})},rpc,authorize:async()=>true,now:()=>now,
      reconcile:async()=>++reconciliations===1?{status:'processing'}:{status:'confirmed',finalized:true,complete:true,traceId:'trace-1',transactionHash:'ab'.repeat(32)}});
    await worker.process('1',response.id);
    assert.equal((await engine.withdrawal('1','payment-1')).status,'under_review');
    await worker.process('1',response.id);
    await worker.process('1',response.id);
    assert.equal(broadcasts,1);assert.equal(signatures,1);
    const final=await engine.withdrawal('1','payment-1');assert.equal(final.status,'confirmed');assert.equal(final.hash,'ab'.repeat(32));assert.equal(final.signedBoc,undefined);
    const count=(await pg.query("SELECT count(*)::int AS n FROM ton_webhook_outbox WHERE event_type='withdrawal.confirmed'")).rows[0].n;
    assert.equal(count,1);await worker.process('1',response.id);assert.equal(broadcasts,1);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM ton_usd_reservations')).rows[0].n,1);
    await assert.rejects(engine.balance('2',accountId,nativeId),{code:'ACCOUNT_NOT_FOUND'});
    const rejected=await engine.submit('1','payment-rejected',input,{kind:'tenant',tenantId:'1'});
    const rejectWorker=createWithdrawalWorker({db,rpc,signer:{lookup:async(_context,cancel)=>({status:cancel?'cancelled':'not_found'}),execute:async()=>{throw Error('Rejected payments must never be signed');}},authority:{enqueue:async()=>{},grant:async()=>({status:'rejected',cancellationCapability:{}})},authorize:async()=>true,reconcile:async()=>{throw Error('An unsigned rejected payment must not reach network reconciliation');},now:()=>now});
    await rejectWorker.process('1',rejected.id);
    assert.equal((await engine.withdrawal('1','payment-rejected')).status,'failed');
    assert.equal((await engine.withdrawal('1','payment-rejected')).errorCode,'AUTHORITY_REQUEST_REJECTED');
    assert.equal((await engine.submit('1','payment-after-rejection',input)).status,'awaiting_authority');
  }finally{await pg.close();}
});

test('TON HD child numbering is reserved monotonically and hot roots permit only index zero',async()=>{
  const {pg,db}=await fixture();
  try{
    const certify=createWalletSetupProof('aa'.repeat(32));
    const engine=createTonEngine({db,rpc:{},executionEnabled:true,certifySetup:certify.issue,now:()=>now});
    const requester={kind:'tenant',tenantId:'1',credentialId:'1',scopes:['wallets:write']};
    const setup=await engine.createRoot('1',{label:'Primary'},requester);assert.equal(setup.requiresAuthorityApproval,false);
    const signer={lookup:async()=>({status:'not_found'}),execute:async context=>context.operation==='create'?{rootId:context.rootId,walletVersion:'v5r1',firstAddress:walletAddress(seed,0)}:{rootId:context.rootId,accountIndex:context.accountIndex,address:walletAddress(seed,context.accountIndex),walletVersion:'v5r1'}};
    const worker=createSetupWorker({db,signer,authority:{enqueue:async()=>{},grant:async context=>{certify.verify(context);return {status:'approved',capability:{}};}},authorize:async()=>true,now:()=>now});
    await worker.run();
    const batch=await engine.derive('1',setup.rootId,3,requester);assert.deepEqual(batch.operations.map(row=>row.accountIndex),[0,1,2]);
    await worker.run();const accounts=(await engine.accounts('1',setup.rootId)).items;assert.deepEqual(accounts.map(row=>Number(row.account_index)),[0,1,2]);
    assert.equal(new Set(accounts.map(row=>row.address)).size,3);
    assert.equal((await engine.derive('1',setup.rootId,1,requester)).operations[0].accountIndex,3);
    const hot=await engine.createRoot('1',{label:'Hot',kind:'hot'},requester);await worker.run();
    await assert.rejects(engine.derive('1',hot.rootId,2,requester),{code:'CHILD_LIMIT_EXCEEDED'});
    assert.equal((await engine.derive('1',hot.rootId,1,requester)).operations[0].accountIndex,0);
    await assert.rejects(engine.derive('1',hot.rootId,1,requester),{code:'CHILD_LIMIT_EXCEEDED'});
  }finally{await pg.close();}
});

test('TON USD amounts round reservations up and reject stale/foreign asset prices',()=>{
  const quote={networkId,assetId:nativeId,source:'test-only',priceE8:'100000000',timestamp:now};
  assert.equal(valueUsd('1',9,quote,nativeId,now),'1');
  assert.throws(()=>valueUsd('1000',9,{...quote,timestamp:now-300001},nativeId,now));
  assert.throws(()=>valueUsd('1000',9,{...quote,networkId:'bsc-mainnet'},nativeId,now));
  assert.throws(()=>valueUsd('1000',9,quote,'ton-mainnet:fake',now));
});
