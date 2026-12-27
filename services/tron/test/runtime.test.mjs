import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {TronWeb} from 'tronweb';
import {createTronEngine,createTronWorker} from '../engine.mjs';
import {createTronSigner} from '../signer.mjs';
import {createTronAuthority} from '../authority.mjs';
import {createWalletSetupProof,createBridgeCodec,issueCapability} from '../security.mjs';
import {createNetworkPolicy} from '../network-policy.mjs';
import {createTronApi} from '../server.mjs';
import {createCipher,createEnvKeyProvider} from '../../../src/infrastructure/security/hd-envelope.js';
import {buildTransfer,GENESIS} from '../transactions.mjs';
import {grants} from '../provision.mjs';
import {createTronScanner} from '../scanner.mjs';
import {hexAddress} from '../domain.mjs';
import {TRANSFER_TOPIC} from '../execution-rpc.mjs';
import {registerTronReviewRoutes} from '../review.mjs';
import {createTronWebhooks} from '../webhooks.mjs';
import {verifySignature} from '../../../src/infrastructure/webhooks/webhook-signature.js';
import Fastify from 'fastify';
const networkId='tron-mainnet',chainId=networkId,native=networkId+':native';
async function database(kind){
 const pg=new PGlite();await pg.exec(await readFile(new URL('../sql/'+kind+'.sql',import.meta.url),'utf8'));
 if(kind==='business')await pg.exec(await readFile(new URL('../sql/002_network_usd_policy.sql',import.meta.url),'utf8'));
 const query=(sql,params)=>/SELECT pg_(advisory|try_advisory)/.test(sql)?Promise.resolve({rows:sql.includes('try_')?[{locked:true}]:[]}):pg.query(sql,params);
 return {query,exec:s=>pg.exec(s),connect:async()=>({query,release(){}}),close:()=>pg.close()};
}
test('TRON durable custody creates three children; approval continues automatically, persists one signature and reconciles exact bytes before releasing funds',async()=>{
 const db=await database('business'),custody=await database('signer'),review=await database('authority');
 try{
  for(const [client,table]of [[db,'tron_instance'],[custody,'tron_signer_instance'],[review,'tron_authority_instance']])await client.query('INSERT INTO '+table+'(network_id,chain_id'+(client===db?',genesis_hash':'')+') VALUES($1,$2'+(client===db?',$3':'')+')',client===db?[networkId,chainId,GENESIS]:[networkId,chainId]);
  await db.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','TRX',6,true)",[networkId,native]);
  const pair=generateKeyPairSync('ed25519'),local=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:'a'.repeat(64)})),proof=createWalletSetupProof('b'.repeat(64));
  const cipher={encrypt:(plain,options)=>local.encrypt(plain.toString(),options),decrypt:(envelope,options)=>Buffer.from(local.decrypt(envelope.ciphertext,envelope.iv,envelope.authTag,{...options,keyVersion:envelope.keyVersion}))};
  const signer=createTronSigner({db:custody,networkId,authorityPublicKey:pair.publicKey,cipher});
  const authority=createTronAuthority({db:review,business:db,networkId,privateKey:pair.privateKey,rpc:{verifyNetworkIdentity:async()=>true},authorizeSetup:async()=>true,verifySetup:proof.verify});
  let final=false,broadcasts=[];
  const rpc={verifyNetworkIdentity:async()=>true,getBalance:async()=>'100000000',preflight:async()=>true,receipt:async()=>final?{completed:true,feeSun:'3000',blockNumber:'101',blockId:'a'.repeat(64)}:null,broadcast:async raw=>{broadcasts.push(raw);return JSON.parse(raw).txID;},estimate:async({from,to,asset,amountAtomic})=>{
   const stamp=Date.now(),expires=stamp+1020000,tx=buildTransfer({from,to,asset,amountAtomic,block:{blockID:'0000000000000064'+'a'.repeat(48),block_header:{raw_data:{number:100,timestamp:stamp-3000}}},expiresAt:expires,now:stamp});
   return {unsigned:JSON.stringify(tx),unsignedHash:tx.txID,nonce:0,transactionExpiresAt:expires,energyFeeLimitSun:'0',maxFeeAtomic:'5000'};
  }};
  const policy=createNetworkPolicy({db,networkId,quotePrice:async()=>({priceE8:'100000000',timestamp:Date.now(),source:'test',networkId,contract:'native:tron'})});
  const engine=createTronEngine({db,networkId,rpc,executionEnabled:true,networkPolicy:policy,autoTenantSetup:true,certifySetup:proof.issue});
  const worker=createTronWorker({db,engine,signer,authority,authorize:async()=>true});
  const actor={kind:'tenant',tenantId:'1',credentialId:'1',scopes:['wallets:write','withdrawals:submit']};
  const root=await engine.createRoot('1',{label:'TRON Root'},actor);assert.equal(root.requiresAuthorityApproval,false);await worker.setup();
  assert.equal((await db.query('SELECT result FROM tron_operations WHERE id=$1',[root.operationId])).rows[0].result.firstAddress,undefined,'Unregistered receiving addresses must not be published');
  await engine.derive('1',root.rootId,3,actor);await worker.setup();
  const accounts=(await engine.accounts('1',root.rootId)).items;assert.deepEqual(accounts.map(a=>String(a.account_index)),['0','1','2']);assert.ok(accounts.every(a=>TronWeb.isAddress(a.address)));assert.equal(new Set(accounts.map(a=>a.address)).size,3);
  assert.equal((await custody.query('SELECT count(*)::int AS n FROM tron_signer_roots')).rows[0].n,1);
  for(const to of [accounts[2].address,accounts[0].address]) {
    const estimate=await rpc.estimate({from:accounts[1].address,to,asset:{kind:'native'},amountAtomic:'1000'});
    const context={id:randomUUID(),operation:'sign',networkId,chainId,tenantId:'1',rootId:root.rootId,accountIndex:1,from:accounts[1].address,to,asset:{kind:'native'},amountAtomic:'1000',unsigned:estimate.unsigned,unsignedHash:estimate.unsignedHash,txId:estimate.unsignedHash,genesisBlockId:GENESIS,transactionExpiresAt:estimate.transactionExpiresAt,energyFeeLimitSun:'0',maxFeeSun:'5000',maxFeeAtomic:'5000',expiresAt:Date.now()+900000};
    const execute=()=>signer.execute(context,issueCapability(pair.privateKey,context,Date.now()+60000));
    if(to===accounts[0].address)assert.ok((await execute()).signedTransaction);
    else await assert.rejects(execute(),{code:'CHILD_DESTINATION_RESTRICTED'});
  }
  for(const version of [0,1])await policy.configure('second',{tenantId:'1',maxSingleUsd:'10',dailyLimitUsd:'20',maxFeeAtomic:'1000000',expectedVersion:version,frozen:false});
  await db.query("INSERT INTO tron_destinations(network_id,tenant_id,address,label,created_by,status) VALUES($1,'1',$2,'Child 1','first','active')",[networkId,accounts[1].address]);
  const input={accountId:accounts[0].id,assetId:native,to:accounts[1].address,amount:'0.1'};
  const request=await engine.submit('1','tron-payment-one',input,actor);assert.equal(request.requiresAuthorityApproval,true);assert.equal(request.usdValue,'0.1');
  assert.equal((await engine.submit('1','tron-payment-one',input,actor)).replayed,true);
  await worker.withdrawals();assert.equal(broadcasts.length,0);
  const pending=(await review.query("SELECT * FROM tron_authority_requests WHERE context->>'operation'='sign'")).rows[0];
  await authority.review({id:pending.id,tenantId:'1',action:'approve',reviewer:'second-admin',expiresAt:new Date(Date.now()+890000).toISOString()});
  await worker.withdrawals();assert.equal(broadcasts.length,1);
  let saved=(await db.query('SELECT * FROM tron_withdrawals')).rows[0];assert.equal(saved.status,'broadcast');assert.ok(saved.signed_tx);assert.ok(saved.tx_hash);assert.equal(saved.signed_tx,broadcasts[0]);
  await worker.withdrawals();assert.equal(broadcasts.length,2);assert.equal(broadcasts[0],broadcasts[1]);
  assert.equal((await db.query('SELECT released_at FROM tron_nonce_reservations')).rows[0].released_at,null);
  final=true;await worker.withdrawals();saved=(await db.query('SELECT * FROM tron_withdrawals')).rows[0];assert.equal(saved.status,'completed');
  assert.ok((await db.query('SELECT released_at FROM tron_nonce_reservations')).rows[0].released_at);
  assert.equal(String((await db.query('SELECT fee_atomic FROM tron_receipts')).rows[0].fee_atomic),'3000');
  final=false;rpc.preflight=async()=>{throw Object.assign(Error('Insufficient funds'),{code:'INSUFFICIENT_BALANCE'});};
  const second=await engine.submit('1','tron-payment-two',input,actor);await worker.withdrawals();
  await authority.review({id:second.id,tenantId:'1',action:'approve',reviewer:'second-admin',expiresAt:new Date(Date.now()+890000).toISOString()});
  await worker.withdrawals();assert.equal((await engine.withdrawal('1','tron-payment-two')).status,'failed');
  assert.equal((await custody.query('SELECT status FROM tron_signer_intents WHERE id=$1',[second.id])).rows[0].status,'cancelled');
  assert.equal(broadcasts.length,2,'A failed unsigned preflight must not broadcast another payment');
  const expired=await engine.createRoot('1',{label:'Expired setup'},actor),future=()=>Date.now()+1021000;
  const futureSigner=createTronSigner({db:custody,networkId,authorityPublicKey:pair.publicKey,cipher,now:future});
  await createTronWorker({db,engine,signer:futureSigner,authority,authorize:async()=>true,now:future}).setup();
  assert.equal((await db.query('SELECT status FROM tron_roots WHERE id=$1',[expired.rootId])).rows[0].status,'failed');
  assert.equal((await custody.query('SELECT count(*)::int AS n FROM tron_signer_roots')).rows[0].n,1,'Expired setup must not create another custody root');
  await assert.rejects(db.query("UPDATE tron_withdrawals SET signed_tx='{}'"),/Immutable signed/);
  await assert.rejects(db.query("DELETE FROM tron_receipts"),/Append-only/);
 }finally{await db.close();await custody.close();await review.close();}
});
test('TRON API binds tenant to the credential and consumes transport replay proofs',async()=>{
 const db=await database('business');let scoped;
 const key='c'.repeat(64),actor={kind:'tenant',tenantId:'1',credentialId:'2',scopes:['wallets:read']};
 const app=createTronApi({db,networkId,key,engine:{roots:async tenantId=>{scoped=tenantId;return {items:[]};}},webhooks:{}});
 try{
  const body={operation:'roots',input:{tenantId:'999'}},codec=createBridgeCodec(key,'business',networkId),headers={'X-TRON-Proof':codec.issue(actor,'POST','/execute',body)};
  const response=await app.inject({method:'POST',url:'/execute',headers,payload:body});assert.equal(response.statusCode,200);assert.equal(scoped,'1');
  assert.notEqual((await app.inject({method:'POST',url:'/execute',headers,payload:body})).statusCode,200);
 }finally{await app.close();await db.close();}
});
test('TRON provisioned database grants deny API changes to policy, catalog and custody data',async()=>{
 const db=await database('business');try{
  await db.exec('CREATE ROLE tron_mainnet_api;CREATE ROLE tron_mainnet_worker;CREATE ROLE tron_mainnet_reviewer;');
  // Database-level statements are checked by the real host provisioner; the
  // table grants are exercised here against PostgreSQL-compatible storage.
  await db.exec(grants(networkId,'business').split('\n').filter(line=>!line.includes(' ON DATABASE ')).join('\n'));
  const row=(await db.query("SELECT has_table_privilege('tron_mainnet_api','tron_policies','UPDATE') AS policy,has_table_privilege('tron_mainnet_api','tron_assets','UPDATE') AS assets,has_table_privilege('tron_mainnet_reviewer','tron_assets','UPDATE') AS review")).rows[0];
  assert.deepEqual(row,{policy:false,assets:false,review:true});
 }finally{await db.close();}
});
test('TRON scanner credits canonical native and TRC20 deposits once and quarantines a changed solidified block',async()=>{
 const db=await database('business');try{
  await db.query('INSERT INTO tron_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,GENESIS]);
  const root=randomUUID(),account=randomUUID(),owner=TronWeb.address.fromPrivateKey('1'.repeat(64)),sender=TronWeb.address.fromPrivateKey('2'.repeat(64)),contract=TronWeb.address.fromPrivateKey('3'.repeat(64)),token=networkId+':trc20:'+contract,hash='b'.repeat(64),blockId='0000000000000064'+'a'.repeat(48);
  await db.query("INSERT INTO tron_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Root','active')",[networkId,root]);
  await db.query("INSERT INTO tron_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,0,$4)",[networkId,account,root,owner]);
  await db.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','TRX',6,true)",[networkId,native]);
  await db.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20','TOKEN',6,$3,$4,true)",[networkId,token,contract,'0x'+'a'.repeat(64)]);
  const block={blockID:blockId,block_header:{raw_data:{number:100}},transactions:[{txID:hash,ret:[{contractRet:'SUCCESS'}],raw_data:{contract:[{type:'TransferContract',parameter:{value:{owner_address:hexAddress(sender),to_address:hexAddress(owner),amount:1000000}}}]}}]};
  const info={id:hash,blockNumber:100,log:[{address:hexAddress(contract).slice(2),topics:[TRANSFER_TOPIC,hexAddress(sender).slice(2).padStart(64,'0'),hexAddress(owner).slice(2).padStart(64,'0')],data:'f4240'.padStart(64,'0')}]};
  const rpc={verifyNetworkIdentity:async()=>true,finalizedHeight:async()=>'100',call:async path=>path.endsWith('getblockbynum')?block:[info]};
  const scanner=createTronScanner({db,networkId,rpc,startHeight:'100'});await scanner.run();await scanner.run();
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_chain_events')).rows[0].n,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_outbox')).rows[0].n,2);
  block.blockID='c'.repeat(64);await assert.rejects(scanner.run(),{code:'FINALIZED_REORG'});
  assert.equal((await db.query('SELECT status FROM tron_scanner_cursor')).rows[0].status,'quarantined');
 }finally{await db.close();}
});
test('TRON review rejects the first administrator and requires fresh second-admin MFA',async()=>{
 const app=Fastify();let canApprove=false,valid=false,decisions=0;
 app.addHook('preHandler',async request=>{request.reviewIdentity={email:'second@example.test',role:'admin',user_id:'2',canApprove};});
 registerTronReviewRoutes(app,{identity:{consumeMfa:async()=>{if(!valid)throw Error('expired');}},services:new Map([[networkId,{authority:{review:async input=>{assert.equal(input.reviewer,'second@example.test');decisions++;return {status:'approved'};}},settings:{}}]])});
 try{
  const request={method:'POST',url:'/api/v1/dashboard/tron-review/tron-mainnet/review',payload:{id:randomUUID(),tenantId:'1',action:'approve',totp:'123456'}};
  assert.equal((await app.inject(request)).statusCode,403);canApprove=true;
  assert.equal((await app.inject(request)).statusCode,401);valid=true;
  assert.equal((await app.inject(request)).statusCode,200);assert.equal(decisions,1);
 }finally{await app.close();}
});
test('TRON webhook delivery retries the same event, signs its HTTPS body and isolates tenants',async()=>{
 const db=await database('business');try{
  await db.query('INSERT INTO tron_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,GENESIS]);
  const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:'d'.repeat(64)})),sent=[];let success=false;
  const hooks=createTronWebhooks({db,networkId,cipher,send:async(url,options)=>{sent.push({url,...options});return {status:success?200:500};}});
  const endpoint=await hooks.create('1','https://example.com/tron-webhook');
  await db.query("INSERT INTO tron_outbox(id,network_id,tenant_id,event_type,payload) VALUES($1,$2,'1','withdrawal.completed',$3::jsonb)",[randomUUID(),networkId,JSON.stringify({hash:'a'.repeat(64)})]);
  await hooks.run();assert.equal(sent.length,1);assert.equal((await db.query('SELECT delivered_at FROM tron_outbox')).rows[0].delivered_at,null);
  await db.query('UPDATE tron_outbox SET available_at=now()');success=true;await hooks.run();assert.equal(sent.length,2);assert.equal(sent[0].headers['X-Blackchin-Event-Id'],sent[1].headers['X-Blackchin-Event-Id']);
  assert.equal(verifySignature({secret:endpoint.secret,eventId:sent[1].headers['X-Blackchin-Event-Id'],body:sent[1].body,header:sent[1].headers['X-Blackchin-Signature']}).valid,true);
  assert.equal((await hooks.list('2')).items.length,0);await assert.rejects(hooks.disable('2',endpoint.id));
 }finally{await db.close();}
});
test('TRON readiness reports stale scanner backlog instead of advertising execution as ready',async()=>{
 const db=await database('business');try{
  await db.query('INSERT INTO tron_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,GENESIS]);
  for(const name of ['custody','scanner','withdrawals','webhooks'])await db.query("INSERT INTO tron_worker_health(name,status,last_success) VALUES($1,'ok',now())",[name]);
  await db.query('INSERT INTO tron_scanner_cursor(network_id,height,block_hash) VALUES($1,100,$2)',[networkId,'a'.repeat(64)]);
  const engine=createTronEngine({db,networkId,executionEnabled:true,rpc:{verifyNetworkIdentity:async()=>true,finalizedHeight:async()=>201n}});
  assert.equal((await engine.health()).executionReady,false);
  await db.query('UPDATE tron_scanner_cursor SET height=201');assert.equal((await engine.health()).executionReady,true);
 }finally{await db.close();}
});
