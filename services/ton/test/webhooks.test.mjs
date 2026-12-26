import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createTonWebhooks} from '../webhooks.mjs';
import {webhookCipher} from '../runtime.mjs';
import {emit} from '../storage.mjs';
test('TON webhook delivery retries only its endpoint with stable event IDs and an encrypted signing secret',async()=>{
 const pg=new PGlite(),db={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
 try{
  await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));const attempts=[];
  const hooks=createTonWebhooks({db,cipher:webhookCipher('ab'.repeat(32)),validate:async()=>({ok:true}),send:async(url,request)=>{attempts.push({url,...request});return {status:attempts.length===1?503:200};}});
  const endpoint=await hooks.create('1','https://example.com/hook');
  const envelope=(await pg.query('SELECT secret_envelope FROM ton_webhook_endpoints')).rows[0].secret_envelope;assert.ok(!JSON.stringify(envelope).includes(endpoint.secret));
  const id=await emit(db,'1','deposit.confirmed',{amountAtomic:'1000'});await hooks.run();assert.equal(attempts.length,1);
  assert.equal((await pg.query('SELECT status FROM ton_webhook_deliveries')).rows[0].status,'pending');
  await pg.query('UPDATE ton_webhook_deliveries SET next_attempt_at=now()');await hooks.run();
  assert.equal(attempts.length,2);assert.equal(attempts[0].headers['X-Blackchin-Event-Id'],id);assert.equal(attempts[1].headers['X-Blackchin-Event-Id'],id);assert.ok(attempts[1].headers['X-Blackchin-Signature']);assert.equal(attempts[0].body,attempts[1].body);
  await hooks.run();assert.equal(attempts.length,2);assert.equal((await hooks.list('1')).items[0].secret,undefined);
  await hooks.disable('1',endpoint.id);await emit(db,'1','withdrawal.failed',{});await hooks.run();assert.equal(attempts.length,2);
 }finally{await pg.close();}
});
