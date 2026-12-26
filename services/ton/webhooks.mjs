import {randomBytes,randomUUID} from 'node:crypto';
import {TON,fail} from './domain.mjs';
import {transaction} from './storage.mjs';
import {validateWebhookDestination} from '../../src/infrastructure/security/ssrf-guard.js';
import {pinnedHttpsRequest} from '../../src/infrastructure/webhooks/pinned-https.js';
import {buildSignatureHeader} from '../../src/infrastructure/webhooks/webhook-signature.js';

export function createTonWebhooks({db,cipher,send=pinnedHttpsRequest,validate=validateWebhookDestination}){
  const aad=(tenant,id)=>`ton-webhook:${TON.id}:${tenant}:${id}`;
  return {
    async list(tenantId){return {items:(await db.query('SELECT id,url,enabled,created_at FROM ton_webhook_endpoints WHERE network_id=$1 AND tenant_id=$2',[TON.id,tenantId])).rows};},
    async create(tenantId,url){
      if(!(await validate(url)).ok)throw fail('INVALID_WEBHOOK_DESTINATION');
      const id=randomUUID(),secret=randomBytes(32).toString('hex'),envelope=await cipher.encrypt(secret,{aad:aad(tenantId,id)});
      await db.query('INSERT INTO ton_webhook_endpoints(id,network_id,tenant_id,url,secret_envelope) VALUES($1,$2,$3,$4,$5::jsonb)',[id,TON.id,tenantId,url,JSON.stringify(envelope)]);
      return {id,url,secret,warning:'Save the webhook secret now. It is returned only once.'};
    },
    async disable(tenantId,id){const row=(await db.query('UPDATE ton_webhook_endpoints SET enabled=false WHERE network_id=$1 AND tenant_id=$2 AND id=$3 RETURNING id,enabled',[TON.id,tenantId,id])).rows[0];if(!row)throw fail('WEBHOOK_NOT_FOUND');return row;},
    async run(){
      await transaction(db,async client=>{
        const events=(await client.query('SELECT * FROM ton_webhook_outbox WHERE network_id=$1 AND fanned_out_at IS NULL ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED',[TON.id])).rows;
        for(const event of events){
          await client.query('INSERT INTO ton_webhook_deliveries(event_id,endpoint_id) SELECT $1,id FROM ton_webhook_endpoints WHERE network_id=$2 AND tenant_id=$3 AND enabled=true AND created_at<=$4 ON CONFLICT DO NOTHING',[event.event_id,TON.id,event.tenant_id,event.created_at]);
          await client.query('UPDATE ton_webhook_outbox SET fanned_out_at=now() WHERE event_id=$1',[event.event_id]);
        }
      });
      const jobs=await transaction(db,async client=>{
        const rows=(await client.query("SELECT d.event_id,d.endpoint_id FROM ton_webhook_deliveries d WHERE (d.status='pending' AND d.next_attempt_at<=now()) OR (d.status='sending' AND d.locked_until<now()) ORDER BY d.next_attempt_at LIMIT 10 FOR UPDATE SKIP LOCKED")).rows;
        for(const row of rows)await client.query("UPDATE ton_webhook_deliveries SET status='sending',attempts=attempts+1,locked_until=now()+interval '60 seconds' WHERE event_id=$1 AND endpoint_id=$2",[row.event_id,row.endpoint_id]);return rows;
      });
      for(const job of jobs){
        const row=(await db.query('SELECT d.attempts,e.*,o.event_type,o.payload,o.tenant_id AS event_tenant FROM ton_webhook_deliveries d JOIN ton_webhook_endpoints e ON e.id=d.endpoint_id JOIN ton_webhook_outbox o ON o.event_id=d.event_id WHERE d.event_id=$1 AND d.endpoint_id=$2',[job.event_id,job.endpoint_id])).rows[0];
        if(!row?.enabled){await db.query("UPDATE ton_webhook_deliveries SET status='dead',locked_until=NULL WHERE event_id=$1 AND endpoint_id=$2",[job.event_id,job.endpoint_id]);continue;}
        let delivered=false,secret;
        try{
          if(row.network_id!==TON.id||row.tenant_id!==row.event_tenant)throw fail('WEBHOOK_TENANT_MISMATCH');
          secret=await cipher.decrypt(row.secret_envelope,{aad:aad(row.tenant_id,row.id)});
          const body=JSON.stringify({id:job.event_id,networkId:TON.id,tenantId:row.tenant_id,type:row.event_type,data:row.payload});
          const response=await send(row.url,{method:'POST',signal:AbortSignal.timeout(5000),body,headers:{'Content-Type':'application/json','X-Blackchin-Event-Id':job.event_id,'X-Blackchin-Event-Type':row.event_type,'X-Blackchin-Signature':buildSignatureHeader({secret:Buffer.isBuffer(secret)?secret.toString('utf8'):secret,eventId:job.event_id,body})}});
          delivered=response.status>=200&&response.status<300;
        }catch{/* Retry only this delivery; never the financial operation. */}finally{if(Buffer.isBuffer(secret))secret.fill(0);}
        await db.query("UPDATE ton_webhook_deliveries SET status=$3,delivered_at=CASE WHEN $3='delivered' THEN now() ELSE NULL END,locked_until=NULL,next_attempt_at=now()+($4::text||' seconds')::interval WHERE event_id=$1 AND endpoint_id=$2",[job.event_id,job.endpoint_id,delivered?'delivered':row.attempts>=12?'dead':'pending',Math.min(3600,5*2**row.attempts)]);
      }
    }
  };
}
