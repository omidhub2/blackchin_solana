import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createEvmRpc } from '../rpc.mjs';
import { ERC20, transferCall, assetId } from '../domain.mjs';
import { createEvmSettings } from '../settings.mjs';
import { registerEvmReviewRoutes } from '../review.mjs';

const contract='0x'+'b'.repeat(40),hash='0x'+'a'.repeat(64);
test('custom metadata is read from the selected chain with true token decimals and deployed code',async()=>{
  let chain='0x38';
  const fetchImpl=async(_url,options)=>{
    const body=JSON.parse(options.body);let result;
    if(body.method==='eth_chainId')result=chain;
    if(body.method==='eth_getBlockByNumber')result={hash};
    if(body.method==='eth_getCode')result='0x60006000';
    if(body.method==='eth_call'){
      const method=['name','symbol','decimals'].find(name=>ERC20.encodeFunctionData(name)===body.params[0].data);
      result=ERC20.encodeFunctionResult(method,[{name:'Custom token',symbol:'CUSTOM',decimals:8}[method]]);
    }
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:body.id,result})};
  };
  const rpc=createEvmRpc({networkId:'bsc-mainnet',url:'https://primary.example',expectedGenesisHash:hash,fetchImpl});
  const result=await rpc.inspectToken(contract);
  assert.equal(result.symbol,'CUSTOM');assert.equal(result.decimals,8);assert.equal(result.chainId,'56');
  assert.match(result.codeHash,/^0x[0-9a-f]{64}$/);
  chain='0x1';await assert.rejects(rpc.inspectToken(contract),{code:'EVM_NETWORK_IDENTITY_MISMATCH'});
});

test('import rejects stale metadata or unsupported logs before any database mutation',async()=>{
  let logs=false,writes=0;
  const rpc={verifyToken:async()=>({contract,decimals:8,codeHash:hash}),inspectToken:async()=>({contract,decimals:8,codeHash:hash,symbol:'CUSTOM'}),probeTokenLogs:async()=>{if(!logs)throw Object.assign(Error(),{code:'TOKEN_LOG_SUPPORT_REQUIRED'});return true;}};
  const db={connect:async()=>{writes++;throw Error('must not write');},query:async()=>({rows:[]})};
  const settings=createEvmSettings({db,networkId:'bsc-mainnet',rpc});
  await assert.rejects(settings.token('reviewer',{contract,decimals:8,symbol:'CUSTOM',expectedCodeHash:'0x'+'c'.repeat(64),enabled:true}),{code:'TOKEN_PREVIEW_CHANGED'});
  await assert.rejects(settings.token('reviewer',{contract,decimals:8,symbol:'CUSTOM',expectedCodeHash:hash,enabled:true}),{code:'TOKEN_LOG_SUPPORT_REQUIRED'});
  assert.equal(writes,0);
  assert.equal((await settings.previewToken({contract})).canEnable,false);
});

test('preview is read-only and restricted; importing still consumes fresh second-admin MFA',async t=>{
  const app=Fastify();t.after(()=>app.close());let canApprove=false,mfa=0,previews=0,imports=0;
  app.addHook('preHandler',async request=>{request.reviewIdentity={email:'second@example.test',role:'admin',user_id:'2',canApprove};});
  registerEvmReviewRoutes(app,{identity:{consumeMfa:async(_user,code)=>{mfa++;if(code!=='654321')throw Error('invalid');}},services:new Map([['bsc-mainnet',{settings:{previewToken:async()=>{previews++;return {symbol:'CUSTOM'};},token:async()=>{imports++;return {enabled:true};}}}]])});
  const prefix='/api/v1/dashboard/evm-review/bsc-mainnet/';
  assert.equal((await app.inject({method:'POST',url:prefix+'token-preview',payload:{contract}})).statusCode,403);
  canApprove=true;
  assert.equal((await app.inject({method:'POST',url:prefix+'token-preview',payload:{contract}})).statusCode,200);
  assert.equal(previews,1);assert.equal(mfa,0);assert.equal(imports,0);
  assert.equal((await app.inject({method:'POST',url:prefix+'token',payload:{contract}})).statusCode,401);
  assert.equal((await app.inject({method:'POST',url:prefix+'token',payload:{contract,totp:'654321'}})).statusCode,200);
  assert.equal(mfa,2);assert.equal(imports,1);
});

test('known taxed catalog tokens cannot create exact-amount outgoing transfers',()=>{
  for(const token of ['0xfb5b838b6cfeedc2873ab27866079ac55363d37e','0xc748673057861a797275cd8a068abb95a902e8de'])assert.throws(()=>transferCall({id:assetId('bsc-mainnet',token),kind:'erc20',contract_address:token},contract,'1'),{code:'TOKEN_TRANSFER_ADAPTER_REQUIRED'});
});
