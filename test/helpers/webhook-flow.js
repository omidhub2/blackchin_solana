import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createWebhookDeliveryWorker } from '../../src/workers/webhook-delivery.worker.js';
import * as outbox from '../../src/infrastructure/database/webhook-outbox.repository.js';
import { verifySignature } from '../../src/infrastructure/webhooks/webhook-signature.js';

export async function exerciseWebhookDelivery({db,webhookEndpoints,call,admin,viewer}) {
  const endpointUrl='https://93.184.216.34/hooks';
  const path='/api/v1/dashboard/webhooks';
  assert.equal((await call(path,{method:'POST',headers:viewer,body:{tenantId:42,endpointUrl}})).status,403);
  const registered=await call(path,{method:'POST',headers:admin,body:{tenantId:42,endpointUrl}});
  assert.equal(registered.status,201,JSON.stringify(registered.data));
  const secret=registered.data.secret;
  const list=await call(path+'/endpoints?tenantId=42',{headers:admin});
  assert.equal(list.status,200);
  assert.ok(!JSON.stringify(list.data).includes(secret));
  const received=[];let first=true;const errors=[];
  const receiver=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=Buffer.concat(chunks).toString();
      assert.equal(verifySignature({secret,header:req.headers['x-blackchin-signature'],eventId:req.headers['x-blackchin-event-id'],body}).valid,true);
      received.push({id:req.headers['x-blackchin-event-id'],type:req.headers['x-blackchin-event-type']});
      res.statusCode=first?503:204;first=false;res.end();
    }catch(error){errors.push(error.message);res.statusCode=400;res.end();}
  });
  receiver.listen(0,'127.0.0.1');await once(receiver,'listening');
  const local=`http://127.0.0.1:${receiver.address().port}/hooks`;
  let transports=0;
  const worker=createWebhookDeliveryWorker({db,outbox,batchSize:100,backoffBaseMs:1,backoffMaxMs:1,
    resolveDestination:event=>webhookEndpoints.resolveForDelivery(event),
    // Test-only transport maps a validated public HTTPS URL to a local receiver.
    // Production URL validation and HTTPS defaults remain unchanged.
    fetchImpl:(url,options)=>{assert.equal(url,endpointUrl);transports++;return fetch(local,options);}});
  try {
    await worker.runOnce();await new Promise(resolve=>setTimeout(resolve,30));await worker.runOnce();
    assert.deepEqual(errors,[]);
    assert.equal(worker.metrics.retried,1);
    assert.ok(worker.metrics.delivered>0);
    for(const type of ['wallet.created','wallet.child.created','deposit.confirmed','withdrawal.broadcast'])assert.ok(received.some(event=>event.type===type),type);
    const repeated=received.filter(event=>event.id===received[0].id);
    assert.equal(repeated.length,2,'Retry must preserve event id');
    const before=transports;await worker.runOnce();assert.equal(transports,before);
    console.log(JSON.stringify({webhookFlow:'passed',adminRegistration:true,signedDeliveries:worker.metrics.delivered,retries:1,stableRetryIdentity:true,realLocalHttp:true,productionHttpsUnchanged:true}));
  }finally{await new Promise(resolve=>receiver.close(resolve));}
}
