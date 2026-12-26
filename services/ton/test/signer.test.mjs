import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,randomUUID,randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createEnvelopeCrypto} from '../../../src/infrastructure/security/envelope-crypto.js';
import {issueCapability} from '../../tron/security.mjs';
import {createTonSigner} from '../signer.mjs';
import {walletAddress} from '../wallet.mjs';

test('private TON signer persists replay evidence, rejects cross-network grants and atomically tombstones unsigned expiry',async()=>{
  const pg=new PGlite(),db={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');let now=1800000000000;
  // Test-only KEK stand-in. Production uses a dedicated Vault Transit provider.
  const keys=new Map();const provider={currentVersion:1,async wrapKey(key){const id=randomBytes(16).toString('base64');keys.set(id,Buffer.from(key));return {wrappedKey:'vault:v1:'+id,keyVersion:1};},async unwrapKey(key){return Buffer.from(keys.get(key.slice('vault:v1:'.length)));}};
  const signer=createTonSigner({db,cipher:createEnvelopeCrypto(provider),authorityPublicKey:publicKey,now:()=>now});
  try{
    await pg.exec(await readFile(new URL('../sql/signer.sql',import.meta.url),'utf8'));
    await pg.query('INSERT INTO ton_signer_instance(network_id,chain_id) VALUES($1,$2)',['ton-mainnet','-239']);
    assert.equal((await signer.health()).ready,true);
    const rootId=randomUUID(),context={id:randomUUID(),rootId,tenantId:'1',networkId:'ton-mainnet',chainId:'-239',operation:'create',expiresAt:now+900000};
    const capability=issueCapability(privateKey,context,now+60000,now);
    const result=await signer.execute(context,capability);
    assert.equal(result.rootId,rootId);
    assert.deepEqual(await signer.execute(context,capability),result);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM ton_signer_roots')).rows[0].n,1);
    const envelope=(await pg.query('SELECT envelope FROM ton_signer_roots')).rows[0].envelope;
    assert.equal(envelope.algorithm,'aes-256-gcm');assert.equal(envelope.ciphertext.length,64);
    assert.deepEqual((await signer.lookup(context)).result,result);
    const derive={...context,id:randomUUID(),operation:'derive',accountIndex:0};
    const child=await signer.execute(derive,issueCapability(privateKey,derive,now+60000,now));
    assert.equal(child.address,result.firstAddress);
    const next={...derive,id:randomUUID(),accountIndex:1};
    const child1=await signer.execute(next,issueCapability(privateKey,next,now+60000,now));
    assert.notEqual(child1.address,child.address);
    await assert.rejects(signer.execute({...next,accountIndex:2},issueCapability(privateKey,{...next,accountIndex:2},now+60000,now)),{code:'SIGNER_IDEMPOTENCY_CONFLICT'});
    const foreign={...next,id:randomUUID(),networkId:'tron-mainnet'};
    await assert.rejects(signer.execute(next,issueCapability(privateKey,foreign,now+60000,now)),{code:'AUTHORITY_CAPABILITY_REJECTED'});
    const pending={...derive,id:randomUUID(),accountIndex:3};
    await assert.rejects(signer.lookup(pending,true),{code:'TON_SIGNER_CANCELLATION_TOO_EARLY'});
    const denied={...derive,id:randomUUID(),accountIndex:9};
    const cancellation=issueCapability(privateKey,{...denied,operation:'cancel',cancellationReason:'authority_rejected'},now+60000,now);
    assert.equal((await signer.lookup(denied,true,cancellation)).status,'cancelled');
    await assert.rejects(signer.execute(denied,issueCapability(privateKey,denied,now+60000,now)),{code:'TON_SIGNER_INTENT_CANCELLED'});
    now+=1020001;
    assert.equal((await signer.lookup(context,true)).status,'completed'); // Expiry never destroys saved evidence.
    assert.equal((await signer.lookup(pending,true)).status,'cancelled');
    assert.equal((await signer.lookup(pending)).status,'cancelled');
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM ton_signer_roots')).rows[0].n,1);
    assert.notEqual(child.address,walletAddress(Buffer.alloc(32,1),0));
  } finally {for(const key of keys.values())key.fill(0);await pg.close();}
});
