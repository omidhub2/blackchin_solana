import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoreClient} from '../apps/walwel/server/core.mjs';
test('Walwel reports the core initial-funding minimum without reflecting arbitrary server text',async()=>{
  const client=createCoreClient({baseUrl:'http://127.0.0.1:3000/api/v1/tenant',apiKey:'a'.repeat(40),
    fetchImpl:async()=>({ok:false,status:400,json:async()=>({error:'RECIPIENT_INITIAL_FUNDING_REQUIRED',message:'untrusted',details:{minimumTransferSol:'0.001'}})})});
  await assert.rejects(client.request('POST','/withdrawals/estimate'),error=>error.code==='RECIPIENT_INITIAL_FUNDING_REQUIRED'&&error.message.includes('0.001 SOL')&&!error.message.includes('untrusted'));
});
test('Walwel accepts server-owned 202 work and never posts it again automatically',async()=>{
  let calls=0;
  const client=createCoreClient({baseUrl:'http://127.0.0.1:3000/api/v1/tenant',apiKey:'a'.repeat(40),
    fetchImpl:async()=>{calls++;return {ok:true,status:202,json:async()=>({status:'processing',signature:null,serverManaged:true})};}});
  assert.equal((await client.request('POST','/withdrawals')).status,'processing');assert.equal(calls,1);
});
