import { readFileSync } from 'node:fs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import { createTronSigner } from './signer.mjs';
import { createPrivateServer } from './transport.mjs';
import { loadConfig, secret, pool, roleFor, assertDatabase } from './config.mjs';
import { createEnvelopeCrypto } from '../../src/infrastructure/security/envelope-crypto.js';
import { createVaultTransitKeyProvider } from '../../src/infrastructure/security/vault-transit-key-provider.js';

const config = loadConfig(), db = pool(config.database,roleFor(config.networkId,'signer'));
if(config.vaultKeyName!=='blackchin-'+config.networkId)throw Error('Dedicated per-network TRON Transit key required');
await assertDatabase(db,'signer',config);
// Re-read the Agent sink on every operation; no static long-lived token copy.
const provider = () => createVaultTransitKeyProvider({ address:config.vaultAddress,token:secret(config.vaultTokenFile),keyName:config.vaultKeyName });
const envelope = () => createEnvelopeCrypto(provider());
const signer = createTronSigner({db,networkId:config.networkId,authorityPublicKey:secret(config.authorityPublicKeyFile),cipher:{ encrypt:(...args)=>envelope().encrypt(...args),decrypt:(...args)=>envelope().decrypt(...args) }});
await signer.health();
let lastVaultHealth=0,vaultProbe=null;
async function health(){
 const result=await signer.health();
 if(Date.now()-lastVaultHealth<10000)return result;
 if(!vaultProbe)vaultProbe=(async()=>{
  const plain=randomBytes(32);let unwrapped;
  try{const p=provider(),wrapped=await p.wrapKey(plain);unwrapped=await p.unwrapKey(wrapped.wrappedKey);if(!timingSafeEqual(plain,unwrapped))throw Error('Vault round-trip failed');lastVaultHealth=Date.now();}
  finally{plain.fill(0);unwrapped?.fill(0);}
 })().finally(()=>{vaultProbe=null;});
 await vaultProbe;return result;
}
const app = createPrivateServer({db,networkId:config.networkId,key:secret(config.transportKeyFile),audience:'signer',methods:{
  '/lookup': body=>signer.lookup(body.context,body.cancelExpired===true,body.cancellationReason??null),
  '/execute': body=>signer.execute(body.context,body.capability),
  '/health': health
}});
await app.listen({host:'127.0.0.1',port:config.port});
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{await app.close();await db.end();});
