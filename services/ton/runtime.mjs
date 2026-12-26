import {fileURLToPath} from 'node:url';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {loadConfig,secret,pool,rpcFor,assertDatabase} from './config.mjs';
import {createPrivateServer,privateClient} from './transport.mjs';
import {createTonSigner} from './signer.mjs';
import {createTonEngine} from './engine.mjs';
import {createTonApi} from './server.mjs';
import {createTonScanner} from './scanner.mjs';
import {createSetupWorker} from './setup-worker.mjs';
import {createWithdrawalWorker} from './withdrawals.mjs';
import {createReconciler} from './chain-evidence.mjs';
import {createExecution} from './execution.mjs';
import {createNetworkPolicy} from './network-policy.mjs';
import {createUsdPrices} from './usd-prices.mjs';
import {createTonWebhooks} from './webhooks.mjs';
import {createWalletSetupProof} from '../tron/security.mjs';
import {createEnvelopeCrypto} from '../../src/infrastructure/security/envelope-crypto.js';
import {createVaultTransitKeyProvider} from '../../src/infrastructure/security/vault-transit-key-provider.js';
import {createCipher,createEnvKeyProvider} from '../../src/infrastructure/security/hd-envelope.js';

export function webhookCipher(key){const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:key}));return {encrypt:(...args)=>cipher.encrypt(...args),decrypt:(envelope,options)=>cipher.decrypt(envelope.ciphertext,envelope.iv,envelope.authTag,{...options,keyVersion:envelope.keyVersion})};}
export async function launch(kind,config){
  if(!['api','worker','signer'].includes(kind))throw Error('Explicit TON service kind required');
  const db=pool(config.database,kind==='signer'?'signer':'business');await assertDatabase(db,kind==='signer'?'signer':'business',config);
  if(kind==='signer'){
    if(config.vaultKeyName!=='blackchin-ton-mainnet')throw Error('Dedicated TON Transit key required');
    const provider=()=>createVaultTransitKeyProvider({address:config.vaultAddress,token:secret(config.vaultTokenFile),keyName:config.vaultKeyName});
    const cipher={encrypt:(...args)=>createEnvelopeCrypto(provider()).encrypt(...args),decrypt:(...args)=>createEnvelopeCrypto(provider()).decrypt(...args)};
    const signer=createTonSigner({db,cipher,authorityPublicKey:secret(config.authorityPublicKeyFile)});
    const app=createPrivateServer({db,key:secret(config.transportKeyFile),audience:'signer',methods:{'/execute':body=>signer.execute(body.context,body.capability),'/lookup':body=>signer.lookup(body.context,body.cancelExpired===true,body.cancellationCapability??null),'/health':async()=>{const plain=randomBytes(32);let unwrapped;try{const p=provider(),wrapped=await p.wrapKey(plain);unwrapped=await p.unwrapKey(wrapped.wrappedKey);if(!timingSafeEqual(plain,unwrapped))throw Error('Vault probe failed');return await signer.health();}finally{plain.fill(0);unwrapped?.fill(0);}}}});
    await app.listen({host:'127.0.0.1',port:config.port});return async()=>{await app.close();await db.end();};
  }
  const rpc=rpcFor(config);await rpc.verifyNetworkIdentity();
  const policy=createNetworkPolicy({quotePrice:createUsdPrices({apiKey:config.pricingKeyFile?secret(config.pricingKeyFile):null})}),execution=createExecution({db,rpc,policy});
  const webhooks=createTonWebhooks({db,cipher:webhookCipher(secret(config.webhookKeyFile))});
  if(kind==='api'){const engine=createTonEngine({db,rpc,policy,prepareTransfer:execution.prepare,executionEnabled:config.executionEnabled===true,withdrawalsEnabled:config.withdrawalsEnabled===true,certifySetup:createWalletSetupProof(secret(config.setupProofKeyFile)).issue});const app=createTonApi({db,key:secret(config.bridgeKeyFile),engine,webhooks});await app.listen({host:'127.0.0.1',port:config.port});return async()=>{await app.close();await db.end();};}
  const signerCall=privateClient({key:secret(config.signerKeyFile),audience:'signer',url:config.signerUrl}),authorityCall=privateClient({key:secret(config.authorityKeyFile),audience:'authority',url:config.authorityUrl});
  const authorizeCall=privateClient({key:secret(config.authorizationKeyFile),audience:'authorization',url:'http://127.0.0.1:3000/'});
  const signer={lookup:(context,cancelExpired=false,cancellationCapability=null)=>signerCall('/lookup',{context,cancelExpired,cancellationCapability}),execute:(context,capability)=>signerCall('/execute',{context,capability})},authority={enqueue:context=>authorityCall('/enqueue',{context}),grant:context=>authorityCall('/grant',{context})};
  const authorize=async context=>(await authorizeCall('/api/v1/internal/ton/ton-mainnet/authorize',{requester:context.requester,tenantId:context.tenantId,operation:context.operation})).allowed===true;
  const scanner=createTonScanner({db,rpc}),setup=createSetupWorker({db,signer,authority,authorize,registerAccount:async(client,account)=>scanner.register(client,account,(await client.query('SELECT * FROM ton_assets WHERE enabled=true')).rows)});
  const withdrawals=createWithdrawalWorker({db,signer,authority,rpc,authorize,reconcile:createReconciler({rpc,db})});let stopping=false;
  const tick=async(name,fn)=>{try{await fn();await db.query("INSERT INTO ton_worker_health(name,status,last_success) VALUES($1,'ok',now()) ON CONFLICT(name) DO UPDATE SET status='ok',last_success=now(),last_error=NULL",[name]);}catch(error){const code=/^[A-Z_]{3,80}$/.test(error.code??'')?error.code:'TON_WORKER_UNAVAILABLE';await db.query("INSERT INTO ton_worker_health(name,status,last_error) VALUES($1,'error',$2) ON CONFLICT(name) DO UPDATE SET status='error',last_error=$2",[name,code]).catch(()=>{});console.error(JSON.stringify({networkId:config.networkId,worker:name,error:code}));}};
  const loop=(async()=>{while(!stopping){await tick('custody',async()=>{await signerCall('/health');await authorityCall('/health');await setup.run();});if(config.withdrawalsEnabled===true)await tick('withdrawals',()=>withdrawals.run());else await db.query("INSERT INTO ton_worker_health(name,status,last_success) VALUES('withdrawals','disabled',now()) ON CONFLICT(name) DO UPDATE SET status='disabled',last_success=now()");await tick('scanner',()=>scanner.run(3));await tick('webhooks',()=>webhooks.run());if(!stopping)await new Promise(resolve=>setTimeout(resolve,3000));}})();
  return async()=>{stopping=true;await loop;await db.end();};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){let close;try{close=await launch(process.argv[2],loadConfig());for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await close();process.exit(0);});}catch{console.error('TON_SERVICE_STARTUP_FAILED');process.exitCode=1;}}
