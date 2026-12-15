import { readFileSync } from 'node:fs';
import { createEvmSigner } from './signer.mjs';
import { createPrivateServer } from './transport.mjs';
import { loadConfig, secret, pool, roleFor, assertDatabase } from './config.mjs';
import { createEnvelopeCrypto } from '../../src/infrastructure/security/envelope-crypto.js';
import { createVaultTransitKeyProvider } from '../../src/infrastructure/security/vault-transit-key-provider.js';

const config = loadConfig(), db = pool(config.database,roleFor(config.networkId,'signer'));
if(config.vaultKeyName!=='blackchin-evm-'+config.networkId)throw Error('Dedicated per-network EVM Transit key required');
await assertDatabase(db,'signer',config);
// Re-read the Agent sink on every operation; no static long-lived token copy.
const envelope = () => createEnvelopeCrypto(createVaultTransitKeyProvider({ address:config.vaultAddress,token:secret(config.vaultTokenFile),keyName:config.vaultKeyName }));
const signer = createEvmSigner({db,networkId:config.networkId,authorityPublicKey:secret(config.authorityPublicKeyFile),cipher:{ encrypt:(...args)=>envelope().encrypt(...args),decrypt:(...args)=>envelope().decrypt(...args) }});
await signer.health();
const app = createPrivateServer({db,networkId:config.networkId,key:secret(config.transportKeyFile),audience:'signer',methods:{
  '/lookup': body=>signer.lookup(body.context,body.cancelExpired===true),
  '/execute': body=>signer.execute(body.context,body.capability),
  '/health': ()=>signer.health()
}});
await app.listen({host:'127.0.0.1',port:config.port});
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{await app.close();await db.end();});
