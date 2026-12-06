import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID, sign } from 'node:crypto';
import pg from 'pg';
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { createUnixSignerClient } from '../../src/infrastructure/security/unix-signer-client.js';
import { createIndependentAuthority } from '../../src/infrastructure/security/authority-service.js';
import { CUSTODY_GENESIS } from '../../src/infrastructure/security/custody-network.js';

/** Real Rust + Vault signing with a Mainnet profile, no chain broadcast. */
export async function exerciseMainnetProfile({directory,socketDirectory,environment,token,authority,authorityDb,approve,wait}) {
 const admin = new pg.Pool({host:socketDirectory,user:'postgres',database:'postgres'});
 let mainnetDb,child;
 try {
  await admin.query('CREATE DATABASE mainnet_profile');
  mainnetDb = new pg.Pool({host:socketDirectory,user:'postgres',database:'mainnet_profile'});
  await mainnetDb.query(readFileSync('nitro/signer-server/schema.sql','utf8'));
  const configFile=join(directory,'mainnet-database');
  const socketPath=join(directory,'mainnet-signer.sock');
  writeFileSync(configFile,`host=${socketDirectory} user=postgres dbname=mainnet_profile connect_timeout=3`,{mode:0o600});
  child=spawn(resolve('nitro/signer-server/target/debug/blackchin-signer-server'),[],{stdio:['ignore','pipe','pipe'],env:{...environment(),SIGNER_DATABASE_CONFIG_FILE:configFile,SIGNER_SOCKET_PATH:socketPath,SIGNER_SOLANA_NETWORK:'mainnet-beta',MAINNET_CUSTODY_ENABLED:'true'}});
  child.stdout.resume();child.stderr.resume();
  await wait(()=>{if(child.exitCode!==null)throw new Error('Mainnet test signer exited');return existsSync(socketPath);});
  const client=createUnixSignerClient({socketPath,bearerToken:token});
  let genesis=CUSTODY_GENESIS['mainnet-beta'];
  const authorize=createIndependentAuthority({db:authorityDb,privateKey:authority.privateKey,network:'mainnet-beta',env:{MAINNET_CUSTODY_ENABLED:'true'},rpc:{
    getGenesisHash:async()=>genesis,isBlockhashValid:async()=>({value:true}),getFeeForMessage:async()=>({value:5000})
  }});
  const base={tenantId:'42',hdWalletId:'7',network:'mainnet-beta',accountIndex:0};
  const creation={...base,operation:'create'};
  await approve('mainnet-profile-create-0001',creation);
  const created=await client.execute(await authorize({approvalReference:'mainnet-profile-create-0001',context:creation}));
  const destination=Keypair.generate().publicKey;
  const message=new Transaction({feePayer:new PublicKey(created.publicKey),recentBlockhash:Keypair.generate().publicKey.toBase58()})
    .add(SystemProgram.transfer({fromPubkey:new PublicKey(created.publicKey),toPubkey:destination,lamports:1000})).serializeMessage().toString('base64');
  const context={...base,operation:'sign',publicKey:created.publicKey,toPublicKey:destination.toBase58(),lamports:1000,intentId:'mainnet-profile-intent-0001'};
  await approve('mainnet-profile-sign-0001',context);
  genesis=CUSTODY_GENESIS.devnet;
  await assert.rejects(authorize({approvalReference:'mainnet-profile-sign-0001',context:{...context,message}}));
  genesis=CUSTODY_GENESIS['mainnet-beta'];
  const grant=await authorize({approvalReference:'mainnet-profile-sign-0001',context:{...context,message}});
  const signed=await client.execute(grant);
  assert.equal(signed.signature.length,64);
  assert.deepEqual(await client.execute(grant),signed);
  const wrong=Buffer.from(JSON.stringify({...base,operation:'derive',network:'devnet',version:1,nonce:randomUUID(),expiresAt:Math.floor(Date.now()/1000)+90}));
  await assert.rejects(client.execute({payload:wrong.toString('base64'),signature:sign(null,wrong,authority.privateKey).toString('base64')}));
  assert.equal((await mainnetDb.query('SELECT network FROM signer_roots')).rows[0].network,'mainnet-beta');
  async function lifecycle(reference,active,lifecycleVersion){
    const request={...base,operation:'set-root-status',active};
    await approve(reference,{...request,lifecycleVersion});
    return authorize({approvalReference:reference,context:request});
  }
  const oldActivation=await lifecycle('mainnet-enable-revision-0001',true,1);
  await client.execute(oldActivation);
  await client.execute(await lifecycle('mainnet-disable-revision-0002',false,2));
  await assert.rejects(client.execute(oldActivation));
  await assert.rejects(client.execute(await lifecycle('mainnet-stale-enable-0001',true,1)));
  assert.equal((await mainnetDb.query('SELECT active FROM signer_roots')).rows[0].active,false);

  console.log(JSON.stringify({mainnetProfile:'passed',realRustSignatures:true,wrongRpcRejected:true,wrongNetworkRejected:true,durableReplay:true,onChainBroadcasts:0}));
 } finally {
  if(child && child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
  await mainnetDb?.end();await admin.end();
 }
}
