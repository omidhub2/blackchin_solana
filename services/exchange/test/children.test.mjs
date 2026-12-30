import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import {createExchangeChildren} from '../children.mjs';

test('existing-HD allocation is unique, user-scoped, and never retried after uncertainty',{skip:!process.env.EXCHANGE_TEST_DATABASE_URL},async()=>{
 const url=new URL(process.env.EXCHANGE_TEST_DATABASE_URL);
 assert.match(url.pathname,/_local$/);
 const db=new pg.Pool({connectionString:url.href,max:5});
 const users=Array.from({length:3},()=>({id:randomUUID(),auth_version:1,status:'active',mfa_verified:true}));
 try{
  if(!(await db.query("SELECT to_regclass('public.exchange_child_requests') AS name")).rows[0].name)await db.query(await fs.readFile(new URL('../children.sql',import.meta.url),'utf8'));
  for(const u of users)await db.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Exchange test','not-a-password','not-a-recovery','active')",[u.id,u.id+'@example.invalid']);
  const root=randomUUID(),remote=[];let posts=0,uncertain=false,mfaCalls=0;
  const core={async request(method,path,options){
   if(method==='POST'){
    assert.equal(path,'/networks/bsc-mainnet/hd-wallets/'+root+'/accounts');assert.deepEqual(options.body,{count:1});posts++;
    if(uncertain)throw Error('response lost');
    const index=remote.length+1;remote.push({id:randomUUID(),network_id:'bsc-mainnet',tenant_id:'2',root_id:root,account_index:index,address:'0x'+String(index).padStart(40,'0'),status:'active'});
    return {rootId:root,operations:[{operationId:randomUUID(),accountIndex:index}]};
   }
   assert.equal(path,'/networks/bsc-mainnet/accounts?rootId='+root);return {items:remote};
  }};
  const adapter=createExchangeChildren({db,core,auth:{consumeMfa:async()=>{mfaCalls++;return 1}},config:{coreTenantId:'2',roots:{'bsc-mainnet':root}}});
  await assert.rejects(adapter.createRoot(),{code:'HD_CREATION_NOT_SUPPORTED'});
  await assert.rejects(adapter.depositAddress({...users[0],mfa_verified:false},{networkId:'bsc-mainnet'}),{code:'ACTIVATION_REQUIRED'});
  await Promise.all([adapter.depositAddress(users[0],{networkId:'bsc-mainnet'}),adapter.depositAddress(users[0],{networkId:'bsc-mainnet'})]);
  assert.equal(posts,1);
  const one=await adapter.overview(users[0],'bsc-mainnet');assert.equal(one.accounts.length,1);assert.equal(mfaCalls,0);
  const repeated=await adapter.depositAddress(users[0],{networkId:'bsc-mainnet'});assert.equal(repeated.account.id,one.accounts[0].id);assert.equal(posts,1);
  const result=await adapter.createAccount(users[1],'bsc-mainnet',{networkId:'bsc-mainnet'});assert.equal(result.state,'completed');assert.equal(posts,2);assert.equal(mfaCalls,1);
  await assert.rejects(adapter.accountAssets(users[1],one.accounts[0].id,'bsc-mainnet'),{code:'NOT_FOUND'});
  const other=(await db.query('SELECT id FROM exchange_child_requests WHERE user_id=$1',[users[0].id])).rows[0];
  await assert.rejects(adapter.action(users[1],other.id,'bsc-mainnet'),{code:'NOT_FOUND'});
  uncertain=true;const lost=await adapter.createAccount(users[2],'bsc-mainnet',{networkId:'bsc-mainnet'});assert.equal(lost.state,'uncertain');assert.equal(posts,3);
  await adapter.createAccount(users[2],'bsc-mainnet',{networkId:'bsc-mainnet'});assert.equal(posts,3);
 }finally{
  const ids=users.map(u=>u.id);await db.query('DELETE FROM exchange_child_accounts WHERE user_id=ANY($1::uuid[])',[ids]);await db.query('DELETE FROM exchange_child_requests WHERE user_id=ANY($1::uuid[])',[ids]);await db.query('DELETE FROM walwel_users WHERE id=ANY($1::uuid[])',[ids]);await db.end();
 }
});

