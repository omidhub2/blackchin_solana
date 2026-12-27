import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildServer} from '../src/api/server.js';
import {createBridgeCodec} from '../services/tron/security.mjs';

test('TON internal authorization uses its network proof without a platform key and retains live credential checks',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'ton-core-auth-'));
 const previous={API_ACCESS_KEY:process.env.API_ACCESS_KEY,TON_BRIDGE_CONFIG_FILE:process.env.TON_BRIDGE_CONFIG_FILE};
 const key='ab'.repeat(32),path='/api/v1/internal/ton/ton-mainnet/authorize';
 await writeFile(join(folder,'key'),key,{mode:0o600});
 await writeFile(join(folder,'bridge.json'),JSON.stringify({networks:[{networkId:'ton-mainnet',authorizationKeyFile:join(folder,'key')}]}),{mode:0o600});
 process.env.API_ACCESS_KEY='platform-test-key-'.repeat(4);process.env.TON_BRIDGE_CONFIG_FILE=join(folder,'bridge.json');
 let active=true,queries=0;
 const db={async query(sql,args){
  queries++;
  if(sql.includes('FROM tenants'))return {rows:[{id:'2',metadata:{application:'walwel'}}]};
  assert.ok(sql.includes('FROM tenant_api_credentials'));assert.equal(args[0],'1');assert.equal(args[1],'2');assert.equal(args[2],'wallets:write');
  return {rows:active?[{id:'1'}]:[]};
 }};
 const app=buildServer({services:{deps:{db}},logger:{level:'silent'}});
 t.after(async()=>{await app.close();for(const [k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(folder,{recursive:true,force:true});});
 const body={requester:{kind:'tenant',tenantId:'2',credentialId:'1',purpose:'walwel'},tenantId:'2',operation:'create'};
 const proof=(audience='ton:authorization',network='ton-mainnet',clock=Date.now)=>createBridgeCodec(key,audience,network,clock).issue({service:'worker'},'POST',path,body);
 const send=(token,payload=body)=>app.inject({method:'POST',url:path,payload,headers:token?{'x-ton-proof':token}:{}});
 const good=await send(proof());assert.equal(good.statusCode,200);assert.deepEqual(good.json(),{allowed:true});
 active=false;assert.deepEqual((await send(proof())).json(),{allowed:false});active=true;
 const before=queries;
 for(const token of [null,'forged',proof('ton:signer'),proof('ton:authorization','bsc-mainnet'),proof('ton:authorization','ton-mainnet',()=>Date.now()-60000)]){
  assert.equal((await send(token)).statusCode,401);
 }
 assert.equal((await send(proof(),{...body,tenantId:'1'})).statusCode,401);
 assert.equal(queries,before,'untrusted proofs must not reach credential queries');
 const unrelated=await app.inject({method:'POST',url:'/api/v1/internal/ton/other-mainnet/authorize',payload:body});
 assert.equal(unrelated.statusCode,401);assert.equal(unrelated.json().error,'UNAUTHORIZED');
 assert.equal((await app.inject({method:'GET',url:'/ops/ready'})).statusCode,401);
});
