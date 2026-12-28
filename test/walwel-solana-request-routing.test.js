import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

// Exercise the real service factory and Authority wire, never a signer or RPC.
test('pinned Walwel tenant proof reaches private SOL authorization even with legacy tenant metadata; corporate signer stays independent',async t=>{
 const names=['DATABASE_URL','SOLANA_NETWORK','ENCRYPTION_KEY','WALLET_SIGNING_MODE','WALWEL_TENANT_ID','SIGNER_SOCKET_PATH','SIGNER_TRANSPORT_TOKEN','AUTHORITY_SOCKET_PATH','AUTHORITY_TRANSPORT_TOKEN','DASHBOARD_AUTH_MODE'];
 const prior=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 t.after(()=>{for(const name of names){if(prior[name]===undefined)delete process.env[name];else process.env[name]=prior[name];}});
 process.env.DATABASE_URL='postgresql://fixture:fixture@127.0.0.1:1/fixture?sslmode=verify-full';process.env.SOLANA_NETWORK='devnet';process.env.ENCRYPTION_KEY='a'.repeat(64);process.env.WALLET_SIGNING_MODE='legacy';process.env.DASHBOARD_AUTH_MODE='local';
 const {createServices,createTenantRequestServices}=await import('../src/core/services.js');
 const db={query:async()=>{throw Error('No database query expected');},connect:async()=>{throw Error('No database connection expected');}};
 const corporateSigner={forWallet(){throw Error('Corporate path must remain independent');}};
 const base=createServices({db,network:'devnet',commitment:'confirmed',remoteWalletSigner:corporateSigner});
 const suffix=randomUUID();
 const socketPath=process.platform==='win32'?'\\\\.\\pipe\\walwel-'+suffix:join(tmpdir(),'ww-'+suffix+'.sock');
 const received=[];
 const server=createServer(socket=>{let data='';socket.on('error',()=>{});socket.on('data',chunk=>{data+=chunk;if(data.includes('\n')){received.push(JSON.parse(data));socket.end(JSON.stringify({ok:false,error:'AUTHORIZATION_REJECTED'})+'\n');}});});
 server.listen(socketPath);await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 Object.assign(process.env,{WALLET_SIGNING_MODE:'remote',WALWEL_TENANT_ID:'2',SIGNER_SOCKET_PATH:socketPath+'-never-sign',SIGNER_TRANSPORT_TOKEN:'s'.repeat(32),AUTHORITY_SOCKET_PATH:socketPath,AUTHORITY_TRANSPORT_TOKEN:'a'.repeat(32)});
 for(const purpose of ['walwel',null]){
  const proof='fixture-action-proof-'+String(purpose),scoped={...db};
  const services=createTenantRequestServices(base,scoped,{id:'2',purpose},{headers:{'x-walwel-proof':proof}});
  assert.equal(services.deps.db,scoped);
  const sign=services.deps.remoteWalletSigner.forWallet({tenantId:'2',hdWalletId:'3',accountIndex:0,publicKey:'source',network:'devnet',toPublicKey:'recipient',amountLamports:'1',intentId:'walwel-withdrawal:'+randomUUID(),approvalReference:'walwel-approval:'+randomUUID()});
  await assert.rejects(sign(Buffer.from('fixture-unsigned-message')),{code:'AUTHORITY_REJECTED'});
  assert.equal(received.at(-1).request.context.walwelProof,proof);
 }
 for(const tenant of [{id:'1',purpose:null},{id:'1',purpose:'walwel'}]){
  const services=createTenantRequestServices(base,{...db},tenant,{headers:{'x-walwel-proof':'forged-proof'}});
  assert.equal(services.deps.remoteWalletSigner,corporateSigner);
 }
 assert.equal(received.length,2);
});
