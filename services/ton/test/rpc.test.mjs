import test from 'node:test';
import assert from 'node:assert/strict';
import {Address,beginCell} from '@ton/core';
import {createTonRpc} from '../rpc.mjs';
const owner=new Address(0,Buffer.alloc(32,1)).toRawString();
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
test('TON RPC pins Mainnet identity and rejects a different provider response id',async()=>{
  let mismatch=false;
  const rpc=createTonRpc({expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async(_url,options)=>{
    const body=JSON.parse(options.body);return json({id:mismatch?'other-id':body.id,ok:true,result:{init:{root_hash:'pinned-root'},last:{workchain:-1,seqno:42}}});
  }});
  assert.equal((await rpc.head()).last.seqno,42);mismatch=true;
  await assert.rejects(rpc.head(),{code:'TON_RPC_RESPONSE_ID_MISMATCH'});
  const foreign=createTonRpc({expectedZerostateRootHash:'wrong-root',fetchImpl:async(_url,options)=>json({id:JSON.parse(options.body).id,ok:true,result:{init:{root_hash:'pinned-root'},last:{workchain:-1,seqno:42}}})});
  await assert.rejects(foreign.head(),{code:'TON_CHAIN_IDENTITY_INVALID'});
});
test('TON RPC never retries a broadcast after HTTP 429 or an uncertain network response and never leaks provider errors',async()=>{
  let calls=0;
  const rpc=createTonRpc({apiKey:'private-token-for-test-only',expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async(_url,options)=>{
    calls++;assert.equal(options.redirect,'error');assert.equal(options.headers['X-API-Key'],'private-token-for-test-only');return new Response('private provider response',{status:429});
  }});
  const boc=beginCell().storeUint(0,1).endCell().toBoc().toString('base64');
  await assert.rejects(rpc.broadcast(boc),error=>error.code==='TON_RPC_RATE_LIMITED'&&!error.message.includes('private'));
  assert.equal(calls,1);
  const unavailable=createTonRpc({intervalMs:0,fetchImpl:async()=>{calls++;throw Error('private credential must never surface');}});
  await assert.rejects(unavailable.broadcast(boc),error=>error.code==='TON_RPC_UNAVAILABLE'&&!error.message.includes('private'));
  assert.equal(calls,2);
});
test('TON historical pagination rejects incomplete cursors and malformed/provider oversized responses',async()=>{
  let calls=0;
  const rpc=createTonRpc({intervalMs:0,fetchImpl:async()=>{calls++;return new Response('not JSON');}});
  await assert.rejects(rpc.transactions(owner,{lt:'100'}),{code:'TON_PAGE_CURSOR_INVALID'});
  await assert.rejects(rpc.transactions(owner,{hash:'ab'.repeat(32)}),{code:'TON_PAGE_CURSOR_INVALID'});
  assert.equal(calls,0);
  await assert.rejects(rpc.balance(owner),{code:'TON_RPC_RESPONSE_INVALID'});
  const large=createTonRpc({intervalMs:0,fetchImpl:async()=>new Response(' '.repeat(4194305))});
  await assert.rejects(large.balance(owner),{code:'TON_RPC_RESPONSE_TOO_LARGE'});
});
test('TON token metadata preserves the issuer symbol and independently checks deployed master code',async()=>{
  const code=beginCell().storeUint(42,8).endCell(),rpc=createTonRpc({expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async(url,options)=>{
    if(url.includes('jetton/masters'))return json({jetton_masters:[{address:owner,code_hash:code.hash().toString('base64'),jetton_content:{symbol:'USD\u20ae',name:'Tether USD',decimals:'6'}}]});
    const body=JSON.parse(options.body),result=body.method==='getMasterchainInfo'?{init:{root_hash:'pinned-root'},last:{workchain:-1,seqno:42}}:body.method==='getAddressInformation'?{state:'active',balance:'1',code:code.toBoc().toString('base64')}:{exit_code:0,stack:[['num','0x1'],null,null,null,null]};return json({id:body.id,ok:true,result});
  }});
  const token=await rpc.inspectToken(owner);assert.equal(token.symbol,'USDT');assert.equal(token.decimals,6);assert.equal(token.codeHash,code.hash().toString('hex'));
});


test('TON Center native envelopes work without an id while ambiguous JSON-RPC replies fail closed',async()=>{
  const value={init:{root_hash:'pinned-root'},last:{workchain:-1,seqno:42}};
  const native=createTonRpc({expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async()=>json({ok:true,result:value,'@extra':'provider-trace'})});
  assert.equal((await native.head()).last.seqno,42);
  for(const envelope of [{jsonrpc:'2.0',result:value},{jsonrpc:'2.0',ok:true,result:value},{result:value},{ok:true,id:null,result:value}]){
    const rpc=createTonRpc({expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async()=>json(envelope)});
    await assert.rejects(rpc.head(),{code:'TON_RPC_RESPONSE_ID_MISMATCH'});
  }
  const foreign=createTonRpc({expectedZerostateRootHash:'wrong-root',intervalMs:0,fetchImpl:async()=>json({ok:true,result:value})});
  await assert.rejects(foreign.head(),{code:'TON_CHAIN_IDENTITY_INVALID'});
});


test('Official USDT supports URI-only display metadata without trusting another token URI',async()=>{
  const master=Address.parse('EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs').toRawString();
  const code=beginCell().storeUint(42,8).endCell();
  let selected=master;
  const rpc=createTonRpc({expectedZerostateRootHash:'pinned-root',intervalMs:0,fetchImpl:async(url,options)=>{
    if(url.includes('jetton/masters'))return json({jetton_masters:[{address:selected,code_hash:code.hash().toString('base64'),jetton_content:{uri:'https://tether.to/usdt-ton.json',decimals:'6'}}]});
    assert.ok(url.startsWith('https://toncenter.com/api/'));
    const body=JSON.parse(options.body),result=body.method==='getMasterchainInfo'?{init:{root_hash:'pinned-root'},last:{workchain:-1,seqno:42}}:body.method==='getAddressInformation'?{state:'active',balance:'1',code:code.toBoc().toString('base64')}:{exit_code:0,stack:[['num','0x1'],null,null,null,null]};
    return json({ok:true,result});
  }});
  const token=await rpc.inspectToken(master);assert.equal(token.symbol,'USDT');assert.equal(token.name,'Tether USD');assert.equal(token.decimals,6);
  selected=owner;
  await assert.rejects(rpc.inspectToken(owner),{code:'JETTON_METADATA_UNSUPPORTED'});
});
