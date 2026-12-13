/** Root-only local demo setup. Secrets are written to restricted files, never stdout. */
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, chmod, chown } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { getDefaultCipher } from '../src/infrastructure/security/hd-envelope.js';
import { createWebhookEndpointService } from '../src/core/webhooks/webhook-endpoint.service.js';
import { recordOperationalEvent } from '../src/infrastructure/database/operational-event.repository.js';

if (process.getuid?.() !== 0 || process.env.SOLANA_NETWORK !== 'mainnet-beta') throw new Error('Root Mainnet operator setup required');
const endpointUrl='https://91.239.211.189/webhooks/demo/withdrawals';
const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:8000});
try {
  await client.connect(); await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('blackchin:webhook-demo:1'))");
  const cipher=getDefaultCipher();
  const existing=(await client.query(`SELECT * FROM tenant_webhook_endpoints WHERE tenant_id=1 AND endpoint_url=$1 ORDER BY id LIMIT 1`,[endpointUrl])).rows[0];
  let secret, endpointId;
  if(existing){
    secret=cipher.decrypt(existing.secret_encrypted,existing.secret_iv,existing.secret_auth_tag,
      {aad:`tenant_webhook_endpoints:1:${endpointUrl}:secret:v1`,keyVersion:existing.encryption_key_version});
    endpointId=String(existing.id);
    await client.query("UPDATE tenant_webhook_endpoints SET status='active',event_types=ARRAY[]::text[] WHERE id=$1",[endpointId]);
  }else{
    const created=await createWebhookEndpointService({db:client,cipher}).create({tenantId:'1',endpointUrl,eventTypes:[]});
    secret=created.secret;endpointId=created.endpoint.id;
    await recordOperationalEvent(client,{tenantId:'1',network:'mainnet-beta',eventType:'webhook_endpoint.created',
      payload:{endpointId,endpointUrl,source:'operator_webhook_demo'},returnMinimal:true});
  }
  let token;
  try{token=(await readFile('/etc/blackchin-webhook-demo/read-token','utf8')).trim();if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid existing token');}
  catch(error){if(error.code!=='ENOENT')throw error;token=randomBytes(32).toString('hex');}
  const group=Number(execFileSync('id',['-g','blackchin'],{encoding:'utf8'}).trim());
  await writeFile('/etc/blackchin-webhook-demo/receiver.env',`DEMO_WEBHOOK_SECRET=${secret}\nDEMO_READ_TOKEN=${token}\n`,{mode:0o600});
  await chmod('/etc/blackchin-webhook-demo/receiver.env',0o600);
  await writeFile('/etc/blackchin-webhook-demo/read-token',token+'\n',{mode:0o640});
  await chown('/etc/blackchin-webhook-demo/read-token',0,group);await chmod('/etc/blackchin-webhook-demo/read-token',0o640);
  await writeFile('/etc/blackchin-production/webhook-demo.env',
    'WEBHOOK_DEMO_READ_URL=http://127.0.0.1:3044/receipts\nWEBHOOK_DEMO_READ_TOKEN_FILE=/etc/blackchin-webhook-demo/read-token\n',{mode:0o640});
  await chown('/etc/blackchin-production/webhook-demo.env',0,group);await chmod('/etc/blackchin-production/webhook-demo.env',0o640);
  await client.query('COMMIT');console.log(JSON.stringify({configured:true,endpointId,endpointUrl,noSecretsPrinted:true}));
}catch{
  await client.query('ROLLBACK').catch(()=>{});console.error('Demo provisioning stopped; no secrets printed.');process.exitCode=1;
}finally{await client.end();}
