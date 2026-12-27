import test from 'node:test';
import assert from 'node:assert/strict';
import {assertHdDestination,assertNetworkChildDestination} from '../src/core/wallets/child-destination.js';
import {assertWalletDestination} from '../apps/walwel/server/child-destination.mjs';
import {createEvmEngine} from '../services/evm/engine.mjs';
import {createTronEngine} from '../services/tron/engine.mjs';
import {createTonEngine} from '../services/ton/engine.mjs';
const error=(message,code,status)=>Object.assign(new Error(message),{code,status});
const restricted={code:'CHILD_DESTINATION_RESTRICTED'};

test('HD destination rule permits Child 0 externally and rejects absent, foreign or nonzero destinations',()=>{
  assert.doesNotThrow(()=>assertHdDestination({index:'0',to:'external',error}));
  assert.doesNotThrow(()=>assertHdDestination({index:'2',to:'own0',childZero:'own0',error}));
  for(const childZero of [null,'otherRoot0','child2'])assert.throws(()=>assertHdDestination({index:1,to:'own0',childZero,error}),restricted);
  for(const index of [undefined,-1,'bad'])assert.throws(()=>assertHdDestination({index,to:'external',error}),restricted);
});

test('network lookup binds the destination to the same network, tenant and HD root',async()=>{
 const calls=[],db={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{address:'0xAbC'}]};}};
 await assertNetworkChildDestination({db,table:'evm_accounts',networkId:'bsc-mainnet',tenantId:'2',account:{root_id:'ownRoot',account_index:'1'},to:'0xabc',normalize:x=>x.toLowerCase(),error});
 assert.deepEqual(calls[0].args,['bsc-mainnet','2','ownRoot']);
 assert.match(calls[0].sql,/account_index=0 AND status='active'/);
 await assert.rejects(assertNetworkChildDestination({db,table:'unsafe_table',account:{},error}),TypeError);
});

test('Walwel destination lookup binds the user, root and network, including existing prepared confirmations',async()=>{
 const calls=[],db={query:async(sql,args)=>{calls.push(args);return {rows:[{public_key:'child0'}]};}};
 const source={account_index:1,root_id:'root',network:'mainnet-beta'};
 await assertWalletDestination(db,{id:'user'},source,'child0');
 assert.deepEqual(calls[0],['user','root','mainnet-beta']);
 await assert.rejects(assertWalletDestination(db,{id:'user'},source,'external'),restricted);
});

for(const networkId of ['bsc-mainnet','ethereum-mainnet','polygon-mainnet','tron-mainnet','ton-mainnet']){
 test(networkId+' enforces the rule before RPC estimates, reservations and customer/admin approvals',async()=>{
  const family=networkId.startsWith('tron')?'tron':networkId.startsWith('ton')?'ton':'evm';
  const zero=family==='tron'?'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t':family==='ton'?'0:'+ '1'.repeat(64):'0x'+'1'.repeat(40);
  const external=family==='tron'?'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7':family==='ton'?'0:'+'2'.repeat(64):'0x'+'2'.repeat(40);
  const source={id:'11111111-1111-4111-8111-111111111111',root_id:'22222222-2222-4222-8222-222222222222',account_index:1,status:'active',root_status:'active',address:family==='ton'?'0:'+'3'.repeat(64):external};
  const selected={id:networkId+':native',kind:'native',symbol:'COIN',decimals:6};
  let writes=0,rpcs=0;
  const query=async(sql,args)=>{
   if(/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)||sql.includes('pg_advisory'))return {rows:[]};
   if(sql.includes('scanner_cursor')||sql.includes('_withdrawals'))return {rows:[]};
   if(sql.includes('account_index=0')){assert.deepEqual(args,[networkId,'2',source.root_id]);return {rows:[{address:zero}]};}
   if(sql.includes('_accounts'))return {rows:[source]};
   if(sql.includes('_assets'))return {rows:[selected]};
   writes++;throw Error('Unexpected write or policy lookup: '+sql);
  };
  const db={query,connect:async()=>({query,release(){}})},sentinel=()=>{rpcs++;throw error('RPC reached','RPC_REACHED');};
  const rpc={estimate:sentinel,verifyNetworkIdentity:async()=>true};
  const options={db,rpc,networkId,executionEnabled:true,withdrawalsEnabled:true,prepareTransfer:sentinel,policy:{}};
  const engine=family==='evm'?createEvmEngine(options):family==='tron'?createTronEngine(options):createTonEngine(options);
  const input={accountId:source.id,assetId:selected.id,to:external,amount:'1'};
  await assert.rejects(engine.estimate('2',input),restricted);
  for(const requester of [null,{kind:'tenant',purpose:'walwel'}])await assert.rejects(engine.submit('2','test-request-12345',input,requester),restricted);
  assert.equal(rpcs,0);assert.equal(writes,0);
  await assert.rejects(engine.estimate('2',{...input,to:zero}),{code:'RPC_REACHED'});
  source.account_index=0;source.address=zero;
  await assert.rejects(engine.estimate('2',input),{code:'RPC_REACHED'});
 });
}
