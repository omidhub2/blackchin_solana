import { loadConfig, secret, pool, rpcFor, roleFor, assertDatabase } from './config.mjs';
import { privateClient } from './transport.mjs';
import { createTronEngine, createTronWorker } from './engine.mjs';
import { createNetworkPolicy } from './network-policy.mjs';
import { createTronScanner } from './scanner.mjs';
import { createTronWebhooks } from './webhooks.mjs';
import { createCipher, createEnvKeyProvider } from '../../src/infrastructure/security/hd-envelope.js';
const config = loadConfig(), db = pool(config.database,roleFor(config.networkId,'worker')), rpc = rpcFor(config);
const scannerBatchSize = config.scannerBatchSize ?? 10;
if (!Number.isSafeInteger(scannerBatchSize) || scannerBatchSize < 1 || scannerBatchSize > 500) throw Error('Scanner batch size must be between 1 and 500');
await assertDatabase(db,'business',config); await rpc.verifyNetworkIdentity();
const signerCall = privateClient({networkId:config.networkId,key:secret(config.signerKeyFile),audience:'signer',url:config.signerUrl});
const authorityCall = privateClient({networkId:config.networkId,key:secret(config.authorityKeyFile),audience:'authority',url:config.authorityUrl});
const authorizationCall = privateClient({networkId:config.networkId,key:secret(config.authorizationKeyFile),audience:'authorization',url:config.coreUrl});
const signer = { lookup:(context,cancelExpired=false,cancellationReason=null)=>signerCall('/lookup',{context,cancelExpired,cancellationReason}),execute:(context,capability)=>signerCall('/execute',{context,capability}) };
const authority = { enqueue:context=>authorityCall('/enqueue',{context}),grant:context=>authorityCall('/grant',{context}) };
const engine = createTronEngine({db,networkId:config.networkId,rpc,networkPolicy:config.policyMode==='network-usd'?createNetworkPolicy({db,networkId:config.networkId}):null}), worker = createTronWorker({db,engine,signer,authority,authorize:async context=>(await authorizationCall('/api/v1/internal/tron/'+config.networkId+'/authorize',{requester:context.requester,tenantId:context.tenantId,operation:context.operation})).allowed===true});
const scanner = createTronScanner({db,networkId:config.networkId,rpc,startHeight:config.scannerStartHeight,nativeTraceMode:config.nativeTraceMode});
const webhooks = createTronWebhooks({db,networkId:config.networkId,cipher:createCipher(createEnvKeyProvider({ENCRYPTION_KEY:secret(config.webhookKeyFile)}))});
let stopping=false;
async function tick(name, fn) {
  try { await fn(); await db.query("INSERT INTO tron_worker_health(name,status,last_success) VALUES($1,'ok',now()) ON CONFLICT(name) DO UPDATE SET status='ok',last_success=now(),last_error=NULL",[name]); }
  catch(error) { const code=/^[A-Z_]+$/.test(error.code??'')?error.code:'TRON_WORKER_UNAVAILABLE'; await db.query("INSERT INTO tron_worker_health(name,status,last_error) VALUES($1,'error',$2) ON CONFLICT(name) DO UPDATE SET status='error',last_error=$2",[name,code]).catch(()=>{}); console.error(JSON.stringify({networkId:config.networkId,worker:name,error:code})); }
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{stopping=true;});
while(!stopping) {
  await tick('custody',async()=>{await signerCall('/health');await authorityCall('/health');await worker.setup();});
  if(config.withdrawalsEnabled===false) {
    await db.query("INSERT INTO tron_worker_health(name,status,last_success) VALUES('withdrawals','disabled',now()) ON CONFLICT(name) DO UPDATE SET status='disabled',last_success=now(),last_error=NULL");
  }else await tick('withdrawals',()=>worker.withdrawals());
  await tick('scanner',()=>scanner.run(scannerBatchSize));
  await tick('webhooks',()=>webhooks.run());
  await new Promise(resolve=>setTimeout(resolve,3000));
}
await db.end();
