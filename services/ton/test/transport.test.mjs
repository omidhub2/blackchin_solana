import test from 'node:test';
import assert from 'node:assert/strict';
import {createBridgeCodec} from '../../tron/security.mjs';
import {createTonApi} from '../server.mjs';
import {tonBridge} from '../../../src/infrastructure/security/ton-bridge.js';

test('TON private API binds network/audience/body, blocks replay, and scopes tenancy from the authenticated actor',async()=>{
  const nonces=new Set(),key='a'.repeat(64),actor={kind:'tenant',tenantId:'1',credentialId:'1',scopes:['wallets:read']};
  const db={async query(_sql,[nonce]){if(nonces.has(nonce))throw Object.assign(Error(),{code:'23505'});nonces.add(nonce);return {rows:[]};}};
  const app=createTonApi({db,key,engine:{accounts:async(tenantId)=>({tenantId}),health:async()=>({ready:true})}});
  const proof=createBridgeCodec(key,'ton:business','ton-mainnet');
  const send=(body,token)=>app.inject({method:'POST',url:'/execute',payload:body,headers:{'x-ton-proof':token??proof.issue(actor,'POST','/execute',body)}});
  try{
    const body={operation:'accounts',input:{tenantId:'2'}},token=proof.issue(actor,'POST','/execute',body);
    assert.deepEqual((await send(body,token)).json(),{tenantId:'1'});
    assert.equal((await send(body,token)).statusCode,401);
    assert.equal((await send({...body,operation:'createRoot'})).statusCode,403);
    const changed={...body,input:{tenantId:'3'}};assert.equal((await send(changed,proof.issue(actor,'POST','/execute',body))).statusCode,401);
    assert.equal((await send(body,createBridgeCodec(key,'business','tron-mainnet').issue(actor,'POST','/execute',body))).statusCode,401);
    assert.equal((await send(body,createBridgeCodec(key,'ton:signer','ton-mainnet').issue(actor,'POST','/execute',body))).statusCode,401);
    assert.equal((await send({operation:'list',input:{resource:'policies'}})).statusCode,403);
  }finally{await app.close();}
});

test('TON without an explicit protected bridge never falls through to another network',async()=>{
  const previous=process.env.TON_BRIDGE_CONFIG_FILE;delete process.env.TON_BRIDGE_CONFIG_FILE;
  try{await assert.rejects(tonBridge('ton-mainnet',{},'health'),{code:'TON_NETWORK_NOT_CONFIGURED'});}
  finally{if(previous!==undefined)process.env.TON_BRIDGE_CONFIG_FILE=previous;}
});
