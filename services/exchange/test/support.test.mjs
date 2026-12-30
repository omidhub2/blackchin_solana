import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import {createExchangeSupport} from '../support.mjs';
import {createWalwelApp} from '../../../apps/walwel/server/app.mjs';

test('support persists owned conversations, deduplicates retries, serializes replies and enforces session/CSRF boundaries',{skip:!process.env.EXCHANGE_TEST_DATABASE_URL},async()=>{
 const url=new URL(process.env.EXCHANGE_TEST_DATABASE_URL);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'5434');assert.match(url.pathname,/_local$/);
 const db=new pg.Pool({connectionString:url.href,max:5}),users=[{id:randomUUID(),status:'pending_mfa',mfa_verified:false},{id:randomUUID(),status:'active',mfa_verified:true}];let app,wallet;
 try{
  if(!(await db.query("SELECT to_regclass('public.exchange_support_tickets') AS name")).rows[0].name)await db.query(await fs.readFile(new URL('../support.sql',import.meta.url),'utf8'));
  for(const u of users)await db.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Support test','not-a-password','not-a-recovery','pending_mfa')",[u.id,u.id+'@example.invalid']);
  const support=createExchangeSupport({db}),input={requestKey:randomUUID(),subject:'A deposit question',department:'deposit',priority:'normal',body:'Please check this public transaction.'};
  const results=await Promise.all([support.create(users[0],input),support.create(users[0],input)]);
  const id=results[0].ticket.id;assert.equal(results[1].ticket.id,id);
  assert.equal((await support.thread(users[0],id)).messages.length,1);
  await assert.rejects(support.create(users[0],{...input,subject:'Changed question'}),{code:'SUPPORT_CONFLICT'});
  await assert.rejects(support.thread(users[1],id),{code:'NOT_FOUND'});
  await assert.rejects(support.reply(users[1],id,{requestKey:randomUUID(),body:'other user',expectedVersion:1}),{code:'NOT_FOUND'});
  const replies=[{requestKey:randomUUID(),body:'First concurrent message',expectedVersion:1},{requestKey:randomUUID(),body:'Second concurrent message',expectedVersion:1}];
  const concurrent=await Promise.allSettled(replies.map(r=>support.reply(users[0],id,r)));
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);assert.equal(concurrent.find(r=>r.status==='rejected').reason.code,'SUPPORT_CONFLICT');
  const winner=replies[concurrent.findIndex(r=>r.status==='fulfilled')];
  assert.equal((await support.reply(users[0],id,winner)).replayed,true);
  await assert.rejects(support.setStatus(users[0],id,{status:'closed',expectedVersion:1}),{code:'SUPPORT_CONFLICT'});
  const closed=await support.setStatus(users[0],id,{status:'closed',expectedVersion:2});assert.equal(closed.ticket.version,3);
  await assert.rejects(support.reply(users[0],id,{requestKey:randomUUID(),body:'cannot append',expectedVersion:3}),{code:'SUPPORT_TICKET_CLOSED'});
  assert.equal((await support.reply(users[0],id,winner)).replayed,true);
  await support.setStatus(users[0],id,{status:'open',expectedVersion:3});
  await assert.rejects(support.setStatus(users[0],id,{status:'answered',expectedVersion:4}),{code:'SUPPORT_INVALID_INPUT'});
  await assert.rejects(support.create(users[0],{...input,body:'x'.repeat(2001)}),{code:'SUPPORT_INVALID_INPUT'});
  const injection=await support.list(users[0],{search:"'; DROP TABLE exchange_support_tickets; --"});assert.equal(injection.items.length,0);
  const auth={authenticate:async token=>token==='one'?users[0]:token==='two'?users[1]:null,csrf:(_u,header)=>header==='test-csrf'};
  app=createWalwelApp({db,auth,wallets:{},support,origin:'https://exchange.example.test',application:'exchange'});
  const headers={cookie:'__Host-exchange-session=one',origin:'https://exchange.example.test','content-type':'application/json','x-csrf-token':'test-csrf'};
  assert.equal((await app.inject({url:'/api/exchange/support/tickets'})).statusCode,401);
  assert.equal((await app.inject({url:'/api/exchange/support/tickets/'+id,headers:{cookie:'__Host-exchange-session=two'}})).statusCode,404);
  assert.equal((await app.inject({url:'/api/exchange/wallets',headers})).statusCode,403,'MFA is still required for financial access');
  assert.equal((await app.inject({method:'POST',url:'/api/exchange/support/tickets',headers:{...headers,'x-csrf-token':'bad'},payload:input})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/exchange/support/tickets',headers:{...headers,origin:'https://untrusted.example'},payload:input})).statusCode,403);
  const response=await app.inject({method:'POST',url:'/api/exchange/support/tickets',headers,payload:{...input,requestKey:randomUUID(),subject:'API-owned request',author:'support',userId:users[1].id}});assert.equal(response.statusCode,200);
  const created=response.json().ticket;
  assert.equal((await support.thread(users[0],created.id)).messages[0].author,'customer');
  assert.equal((await support.list(users[1])).items.length,0);
  for(let i=0;i<55;i++)await db.query('INSERT INTO exchange_support_messages(ticket_id,request_key,body) VALUES($1,$2,$3)',[id,randomUUID(),'Pagination test '+i]);
  const latest=await support.thread(users[0],id);assert.equal(latest.messages.length,50);assert.equal(latest.hasOlder,true);
  const older=await support.thread(users[0],id,{before:latest.messages[0].id});assert.equal(older.messages.length,7);assert.equal(older.hasOlder,false);
  wallet=createWalwelApp({db,auth,wallets:{},support,origin:'https://wallet.example.test'});
  assert.equal((await wallet.inject({url:'/api/walwel/support/status'})).statusCode,404,'Wallet does not acquire Exchange support routes');
 }finally{
  if(app)await app.close();if(wallet)await wallet.close();
  const ids=users.map(u=>u.id);
  await db.query('DELETE FROM exchange_support_messages WHERE ticket_id IN (SELECT id FROM exchange_support_tickets WHERE user_id=ANY($1::uuid[]))',[ids]);
  await db.query('DELETE FROM exchange_support_tickets WHERE user_id=ANY($1::uuid[])',[ids]);
  await db.query('DELETE FROM walwel_users WHERE id=ANY($1::uuid[])',[ids]);await db.end();
 }
});
