import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeAdmin,registerExchangeAdmin} from '../admin.mjs';
import {createWalwelApp} from '../../../apps/walwel/server/app.mjs';
import {createCipher,createEnvKeyProvider} from '../../../src/infrastructure/security/hd-envelope.js';
test('identity evidence is encrypted and bound to the submitting customer, invalid image rejected',async()=>{
 const routes=[],user={id:'11111111-1111-4111-8111-111111111111'};let saved;
 const db={connect:async()=>({...db,release(){}}),query:async(sql,args)=>{if(sql.includes('INSERT INTO exchange_verifications'))saved=JSON.parse(args[1]);return {rows:[]}}};
 const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:'ab'.repeat(32)}));
 registerExchangeAdmin({app:{get(){},route:r=>routes.push(r)},db,session:async()=>user,rate:async()=>{},cipher,wallets:{}});
 const submit=routes.find(r=>r.url==='/api/exchange/verification').handler;
 const body={fullName:'Identity Test',documentNumber:'ID-12345',birthDate:'1990-01-01',image:'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(80)]).toString('base64')};
 assert.equal((await submit({body})).ok,true);
 assert.ok(saved.ciphertext);assert.ok(!JSON.stringify(saved).includes(body.documentNumber));
 const plain=JSON.parse(cipher.decrypt(saved.ciphertext,saved.iv,saved.authTag,{aad:'exchange-verification:'+user.id,keyVersion:saved.keyVersion}));assert.equal(plain.documentNumber,body.documentNumber);
 assert.throws(()=>cipher.decrypt(saved.ciphertext,saved.iv,saved.authTag,{aad:'exchange-verification:another-customer',keyVersion:saved.keyVersion}));
 await assert.rejects(submit({body:{...body,image:'data:text/html;base64,AAAA'}}),{code:'ADMIN_INVALID_INPUT'});
});
test('HTTP boundary requires MFA, origin and CSRF and denies customer privilege escalation',async()=>{
 let member=false,active=true,writes=0;
 const db={query:async sql=>{if(sql.includes('walwel_rate_limits'))return {rows:[{count:1}]};if(sql.includes('SELECT role FROM exchange_admins'))return {rows:member?[{role:'administrator'}]:[]};writes++;return {rows:[]}}};
 const user={id:'11111111-1111-4111-8111-111111111111',status:'active',mfa_verified:true};
 const auth={authenticate:async()=>active?user:{...user,mfa_verified:false},csrf:(_u,header)=>header==='csrf'};
 const app=createWalwelApp({db,auth,wallets:{},origin:'https://example.invalid',application:'exchange',admin:ctx=>registerExchangeAdmin({...ctx,db,wallets:{}})});
 try{
  assert.equal((await app.inject({url:'/api/exchange/admin/session'})).statusCode,403);
  member=true;assert.equal((await app.inject({url:'/api/exchange/admin/session'})).statusCode,200);
  active=false;assert.equal((await app.inject({url:'/api/exchange/admin/session'})).statusCode,403);active=true;
  for(const headers of [{'content-type':'application/json'},{'content-type':'application/json',origin:'https://example.invalid'}]){
   const response=await app.inject({method:'POST',url:'/api/exchange/admin/users/22222222-2222-4222-8222-222222222222/revoke-sessions',headers,payload:{}});assert.equal(response.statusCode,403);
  }
  assert.equal(writes,0);
 }finally{await app.close()}
});
test('admin roles deny customers, disabled membership and auditor mutations',async()=>{
 for(const role of [null,'unknown'])await assert.rejects(authorizeAdmin({query:async()=>({rows:role?[{role}]:[]})},{id:'user'}),{code:'ADMIN_FORBIDDEN'});
 for(const role of ['administrator','support','auditor']){
  const db={query:async(sql,args)=>{assert.match(sql,/active=true/);assert.deepEqual(args,['user']);return {rows:[{role}]}}};
  assert.equal((await authorizeAdmin(db,{id:'user'})).adminRole,role);
  if(role==='auditor')await assert.rejects(authorizeAdmin(db,{id:'user'},true),{code:'ADMIN_FORBIDDEN'});
 }
});
test('every admin route requires active MFA session before looking up membership',async()=>{
 const routes=[];let queries=0;
 registerExchangeAdmin({app:{get:(url,handler)=>routes.push({url,handler,method:'GET'}),route:r=>routes.push(r)},session:async()=>{throw Object.assign(Error('activation'),{code:'ACTIVATION_REQUIRED'})},rate:async()=>{},db:{query:async()=>{queries++;return {rows:[]}}},wallets:{}});
 assert.ok(routes.length>=10);
 for(const r of routes)await assert.rejects(r.handler({method:r.method}),{code:'ACTIVATION_REQUIRED'});
 assert.equal(queries,0);
});
test('asset read uses customer mapping and audits, never entire tenant HD balance',async()=>{
 const routes=[],id='11111111-1111-4111-8111-111111111111';let calls=0,audited=false;
 const db={query:async(sql,args)=>{
  if(sql.includes('exchange_admins'))return {rows:[{role:'auditor'}]};
  if(sql.startsWith('SELECT id FROM walwel_users')){assert.deepEqual(args,[id]);return {rows:[{id}]}}
  if(sql.includes('SELECT * FROM exchange_child_accounts'))return {rows:[{id:'owned',network_id:'bsc-mainnet',address:'public-address',account_index:4}]};
  if(sql.includes('INSERT INTO exchange_admin_audit')){audited=true;return {rows:[]}}
  throw Error('Unexpected query');
 }};
 registerExchangeAdmin({app:{get:(url,handler)=>routes.push({url,handler,method:'GET'}),route:r=>routes.push(r)},session:async()=>({id:'staff'}),rate:async()=>{},db,wallets:{accountAssets:async(owner,account,network)=>{calls++;assert.equal(owner.id,id);assert.equal(account,'owned');assert.equal(network,'bsc-mainnet');return {items:[{symbol:'BNB',amount:null}]}}}});
 const out=await routes.find(r=>r.url.endsWith('/users/:id/assets')).handler({params:{id}});
 assert.equal(calls,1);assert.equal(audited,true);assert.equal(out.items[0].items[0].amount,null);assert.equal(out.ledgerAvailable,false);
});
