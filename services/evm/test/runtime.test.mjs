import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { Transaction, Wallet } from 'ethers';
import { createEvmSigner } from '../signer.mjs';
import { createEvmAuthority } from '../authority.mjs';
import { createEvmEngine, createEvmWorker } from '../engine.mjs';
import { issueCapability, verifyCapability, createBridgeCodec, createWalletSetupProof } from '../security.mjs';
import { assetId, assertSignedIntent, network } from '../domain.mjs';
import { createEvmScanner } from '../scanner.mjs';
import { createEvmRpc } from '../rpc.mjs';
import { createEvmApi } from '../server.mjs';
import { grants, bootstrapPlan } from '../provision.mjs';
import { ERC20 } from '../domain.mjs';
import { createEvmWebhooks } from '../webhooks.mjs';
import { emit } from '../engine.mjs';
import { createCipher,createEnvKeyProvider } from '../../../src/infrastructure/security/hd-envelope.js';
import { verifySignature } from '../../../src/infrastructure/webhooks/webhook-signature.js';
import { registerEvmReviewRoutes } from '../review.mjs';
import Fastify from 'fastify';

const networkId = 'bsc-mainnet', chainId = '56', genesis = '0x' + 'a'.repeat(64);

test('only supported EVM Mainnets are accepted; retired testnets cannot fall back',()=>{
  assert.equal(network('bsc-mainnet').chainId,'56');
  assert.equal(network('ethereum-mainnet').chainId,'1');
  assert.equal(network('polygon-mainnet').chainId,'137');
  for(const id of ['bsc-testnet','ethereum-sepolia'])assert.throws(()=>network(id),error=>error.code==='EVM_NETWORK_NOT_SUPPORTED');
});
test('receive-only mode rejects withdrawals before any database, signer or network access',async()=>{
  const forbidden=()=>{throw Error('must not be called');};
  const engine=createEvmEngine({db:{query:forbidden},networkId:'bsc-mainnet',rpc:{call:forbidden},executionEnabled:true,withdrawalsEnabled:false});
  await assert.rejects(engine.submit('1','deposit-test',{}),error=>error.code==='WITHDRAWALS_DISABLED'&&error.statusCode===403);
});
async function database(kind) {
  const pg = new PGlite();
  await pg.exec(await readFile(new URL('../sql/' + kind + '.sql', import.meta.url), 'utf8'));
  // PGlite has one connection. Production uses PostgreSQL session advisory locks.
  const query = async (sql, params) => {
    if (/SELECT pg_advisory_xact_lock/.test(sql)) return { rows: [] };
    if (/SELECT pg_try_advisory_lock/.test(sql)) return { rows: [{ locked: true }] };
    if (/SELECT pg_advisory_unlock/.test(sql)) return { rows: [] };
    return pg.query(sql, params);
  };
  return { query, exec:sql=>pg.exec(sql), connect: async () => ({ query, release() {} }), close: () => pg.close() };
}
test('capabilities bind the complete intent; bridge proofs bind network, actor, method and body', async () => {
  const keys = generateKeyPairSync('ed25519'), now = 1000000;
  const context = { id: randomUUID(), tenantId: '1', networkId, chainId, amountAtomic: '1' };
  const cap = issueCapability(keys.privateKey, context, now + 60000, now);
  assert.equal(verifyCapability(keys.publicKey, cap, context, now).tenantId, '1');
  assert.throws(() => verifyCapability(keys.publicKey, cap, { ...context, amountAtomic: '2' }, now));
  assert.throws(() => verifyCapability(keys.publicKey, cap, context, now + 60000));
  const codec = createBridgeCodec('x'.repeat(64), 'api', networkId, () => now), seen = new Set();
  const consume = async nonce => { if (seen.has(nonce)) throw Error('replay'); seen.add(nonce); };
  const token = codec.issue({ tenantId: '1' }, 'POST', '/withdrawals', { amount: '1' });
  await assert.rejects(codec.verify(token, 'POST', '/withdrawals', { amount: '2' }, consume));
  assert.deepEqual(await codec.verify(token, 'POST', '/withdrawals', { amount: '1' }, consume), { tenantId: '1' });
  await assert.rejects(codec.verify(token, 'POST', '/withdrawals', { amount: '1' }, consume));
  await assert.rejects(codec.verify('', 'POST', '/', null, consume));
});

test('network identity, EIP-1559 fees, legacy fees and token decimals are verified from RPC',async()=>{
  let chain='0x1';const calls=[];
  const fetchImpl=async(_url,options)=>{
    const body=JSON.parse(options.body);calls.push(body.method);
    const result={eth_chainId:chain,eth_getBalance:'0xde0b6b3a7640000',eth_estimateGas:'0x5208',eth_getTransactionCount:'0x2',eth_maxPriorityFeePerGas:'0x3b9aca00',eth_gasPrice:'0x3b9aca00',eth_getCode:'0x60006000',eth_call:ERC20.encodeFunctionResult('decimals',[6])}[body.method]??{hash:genesis,baseFeePerGas:'0x3b9aca00',number:'0x1'};
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:body.id,result})};
  };
  const ethereum=createEvmRpc({networkId:'ethereum-mainnet',url:'https://rpc.example.test',expectedGenesisHash:genesis,fetchImpl});
  const from=Wallet.createRandom().address,to=Wallet.createRandom().address;
  const eth=await ethereum.estimate({from,to,asset:{kind:'native'},amountAtomic:'1000'});
  assert.equal(Transaction.from(eth.unsigned).type,2);assert.equal(Transaction.from(eth.unsigned).chainId,1n);
  await ethereum.verifyToken(to,6);await assert.rejects(ethereum.verifyToken(to,18));
  chain='0x38';await assert.rejects(ethereum.verifyNetworkIdentity());
  const bsc=createEvmRpc({networkId:'bsc-mainnet',url:'https://rpc.example.test',expectedGenesisHash:genesis,fetchImpl});
  assert.equal(Transaction.from((await bsc.estimate({from,to,asset:{kind:'native'},amountAtomic:'1000'})).unsigned).type,0);
});

test('scanner records direct, internal and ERC20 mint deposits once and quarantines a finalized reorg',async t=>{
  const db=await database('business');t.after(()=>db.close());
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,genesis]);
  const native=assetId(networkId),contract=Wallet.createRandom().address.toLowerCase(),token=assetId(networkId,contract),rootId=randomUUID(),accountId=randomUUID(),owner=Wallet.createRandom().address.toLowerCase(),sender=Wallet.createRandom().address.toLowerCase(),txHash='0x'+'b'.repeat(64);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','tBNB',18,true)",[networkId,native]);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20','USDT',6,$3,$4,true)",[networkId,token,contract,genesis]);
  await db.query("INSERT INTO evm_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Test','active')",[networkId,rootId]);
  await db.query("INSERT INTO evm_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,0,$4)",[networkId,accountId,rootId,owner]);
  const log={...ERC20.encodeEventLog(ERC20.getEvent('Transfer'),['0x'+'0'.repeat(40),owner,1234567n]),address:contract,blockHash:genesis,transactionHash:txHash,logIndex:'0x0'};
  let final=1n;
  const rpc={verifyNetworkIdentity:async()=>true,finalizedHeight:async()=>final,receipt:async()=>({status:'0x1',transactionHash:txHash,blockHash:genesis,logs:[log]}),call:async(method,params)=>{
    if(method==='eth_getBlockByNumber')return {hash:genesis,number:params[0],parentHash:final===1n?'0x'+'0'.repeat(64):'0x'+'c'.repeat(64),transactions:[{hash:txHash,to:owner,from:sender,value:'0x64'}]};
    if(method==='trace_block')return [{transactionHash:txHash,traceAddress:[0],type:'call',action:{callType:'call',to:owner,from:sender,value:'0x32'}}];
    if(method==='eth_getLogs')return [log];throw Error(method);
  }};
  const scanner=createEvmScanner({db,networkId,rpc,startHeight:'1'});
  await scanner.run();await scanner.run();
  const events=(await db.query('SELECT * FROM evm_chain_events')).rows;
  assert.equal(events.length,3);assert.equal(events.find(row=>row.asset_id===token).amount_atomic,'1234567');
  assert.equal(events.find(row=>row.asset_id===token).counterparty,'0x'+'0'.repeat(40));
  final=2n;await assert.rejects(scanner.run());
  assert.equal((await db.query('SELECT status FROM evm_scanner_cursor')).rows[0].status,'quarantined');
});

test('authenticated bridge ignores supplied tenant and enforces existing credential scopes and durable replay protection',async t=>{
  const db=await database('business');t.after(()=>db.close());const key='a'.repeat(64),calls=[];
  const engine={submit:async(tenant,key,input)=>{calls.push({tenant,key,input});return {status:'awaiting_authority'};}};
  const app=createEvmApi({db,networkId,key,engine,webhooks:{}});t.after(()=>app.close());
  const codec=createBridgeCodec(key,'business',networkId),body={operation:'submit',input:{tenantId:'evil',idempotencyKey:'test'}};
  const token=codec.issue({kind:'tenant',tenantId:'1',scopes:['withdrawals:submit']},'POST','/execute',body);
  assert.equal((await app.inject({method:'POST',url:'/execute',payload:body,headers:{'x-evm-proof':token}})).statusCode,200);
  assert.equal(calls[0].tenant,'1');
  assert.notEqual((await app.inject({method:'POST',url:'/execute',payload:body,headers:{'x-evm-proof':token}})).statusCode,200);
  const noScope=codec.issue({kind:'tenant',tenantId:'1',scopes:['wallets:read']},'POST','/execute',body);
  assert.equal((await app.inject({method:'POST',url:'/execute',payload:body,headers:{'x-evm-proof':noScope}})).statusCode,403);
  assert.equal(calls.length,1);
});

test('fresh per-network grants keep API out of policy, asset and signing updates',async t=>{
  const db=await database('business');t.after(()=>db.close());
  for(const kind of ['api','worker','reviewer'])await db.query(`CREATE ROLE evm_bsc_mainnet_${kind}`);
  await db.query('CREATE DATABASE blackchin_evm_bsc_mainnet');
  // Database-level grant names are distinct from the in-memory test database.
  await db.exec(grants(networkId,'business'));
  const row=(await db.query("SELECT has_table_privilege('evm_bsc_mainnet_api','evm_policies','UPDATE') AS policy,has_table_privilege('evm_bsc_mainnet_api','evm_assets','INSERT') AS asset,has_column_privilege('evm_bsc_mainnet_api','evm_withdrawals','signed_tx','UPDATE') AS signing,has_table_privilege('evm_bsc_mainnet_worker','evm_withdrawals','UPDATE') AS worker")).rows[0];
  assert.deepEqual(row,{policy:false,asset:false,signing:false,worker:true});
  assert.ok(!bootstrapPlan(networkId).includes('blackchin_mainnet_v2'));
  await db.query('SET ROLE evm_bsc_mainnet_api');
  await assert.rejects(db.query("UPDATE evm_policies SET frozen=false"));
  await db.query('RESET ROLE');
});

test('webhook outbox retries HTTPS delivery with verified HMAC and keeps tenant secrets encrypted',async t=>{
  const db=await database('business');t.after(()=>db.close());
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,genesis]);
  let success=false,requests=[];
  const webhooks=createEvmWebhooks({db,networkId,cipher:createCipher(createEnvKeyProvider({ENCRYPTION_KEY:'11'.repeat(32)})),send:async(url,options)=>{requests.push({url,...options});return {status:success?200:500};}});
  await assert.rejects(webhooks.create('1','https://127.0.0.1/private'));
  const endpoint=await webhooks.create('1','https://8.8.8.8/fixture');
  const stored=(await db.query('SELECT secret_envelope FROM evm_webhook_endpoints')).rows[0];
  assert.equal(JSON.stringify(stored).includes(endpoint.secret),false);
  await emit(db,networkId,'1','withdrawal.completed',{hash:genesis});
  await webhooks.run();
  assert.equal((await db.query('SELECT delivered_at FROM evm_outbox')).rows[0].delivered_at,null);
  const sent=requests[0];
  assert.equal(verifySignature({secret:endpoint.secret,header:sent.headers['X-Blackchin-Signature'],eventId:sent.headers['X-Blackchin-Event-Id'],body:sent.body}).valid,true);
  await db.query('UPDATE evm_outbox SET available_at=now()');success=true;await webhooks.run();
  assert.ok((await db.query('SELECT delivered_at FROM evm_outbox')).rows[0].delivered_at);
  const count=requests.length;await webhooks.run();assert.equal(requests.length,count);
  await assert.rejects(webhooks.disable('2',endpoint.id));
  assert.equal((await webhooks.disable('1',endpoint.id)).enabled,false);
});

test('EVM private review requires designated second administrator and fresh MFA before issuing a decision',async t=>{
  const app=Fastify();t.after(()=>app.close());let canApprove=false,validCode=false,decisions=0;
  app.addHook('preHandler',async request=>{request.reviewIdentity={email:'admin@example.test',role:'admin',user_id:'1',canApprove};});
  registerEvmReviewRoutes(app,{identity:{consumeMfa:async()=>{if(!validCode)throw Error('invalid');}},services:new Map([[networkId,{authority:{list:async()=>({items:[]}),review:async input=>{assert.equal(input.reviewer,'admin@example.test');decisions++;return {status:'approved'};}},settings:{}}]])});
  const body={id:randomUUID(),tenantId:'1',action:'approve',totp:'123456',expiresAt:new Date(Date.now()+300000).toISOString()},url='/api/v1/dashboard/evm-review/'+networkId+'/review';
  assert.equal((await app.inject({method:'POST',url,payload:body})).statusCode,403);
  canApprove=true;
  assert.equal((await app.inject({method:'POST',url,payload:body})).statusCode,401);
  validCode=true;
  assert.equal((await app.inject({method:'POST',url,payload:body})).statusCode,200);assert.equal(decisions,1);
});

test('private signer persists root/child and native/token signatures; replay and cancellation are safe', async t => {
  const db = await database('signer'); t.after(() => db.close());
  await db.query('INSERT INTO evm_signer_instance(network_id,chain_id) VALUES($1,$2)', [networkId, chainId]);
  const keys = generateKeyPairSync('ed25519'); let now = 1000000;
  // Test cipher only. Production requires Vault envelope encryption.
  const cipher = { encrypt: async (bytes, { aad }) => ({ aad, bytes: bytes.toString('base64') }), decrypt: async (env, { aad }) => { assert.equal(env.aad, aad); return Buffer.from(env.bytes, 'base64'); } };
  const signer = createEvmSigner({ db, networkId, authorityPublicKey: keys.publicKey, cipher, now: () => now });
  const rootId = randomUUID(), base = { tenantId: '1', networkId, chainId, rootId, expiresAt: now + 900000 };
  const execute = context => signer.execute(context, issueCapability(keys.privateKey, context, now + 60000, now));
  const created = await execute({ ...base, id: randomUUID(), operation: 'create' });
  const child = await execute({ ...base, id: randomUUID(), operation: 'derive', accountIndex: 0 });
  assert.equal(child.address, created.firstAddress);
  for (const kind of ['native', 'erc20']) {
    const asset = { kind, ...(kind === 'erc20' ? { contract_address: Wallet.createRandom().address.toLowerCase() } : {}) };
    const to = Wallet.createRandom().address.toLowerCase();
    const { transferCall } = await import('../domain.mjs');
    const call = transferCall(asset, to, '100');
    const tx = Transaction.from({ ...call, chainId: 56n, nonce: 0, gasLimit: 70000n, gasPrice: 1000000000n, type: 0 });
    const context = { ...base, id: randomUUID(), operation: 'sign', accountIndex: 0, from: child.address, to, asset, amountAtomic: '100', unsigned: tx.unsignedSerialized, unsignedHash: tx.unsignedHash, maxFeeAtomic: '70000000000000' };
    const signed = await execute(context);
    assert.equal(assertSignedIntent(signed.signedTransaction, context).from.toLowerCase(), child.address);
    assert.deepEqual(await execute(context), signed);
    await assert.rejects(execute({ ...context, amountAtomic: '101' }));
    assert.throws(() => assertSignedIntent(signed.signedTransaction, { ...context, chainId: '1' }));
  }
  const childOne = await execute({...base,id:randomUUID(),operation:'derive',accountIndex:1});
  for(const kind of ['native','erc20']) {
    const asset={kind,...(kind==='erc20'?{contract_address:Wallet.createRandom().address.toLowerCase()}:{})};
    const {transferCall}=await import('../domain.mjs');
    for(const to of [Wallet.createRandom().address.toLowerCase(),child.address]) {
      const tx=Transaction.from({...transferCall(asset,to,'100'),chainId:56n,nonce:1,gasLimit:70000n,gasPrice:1000000000n,type:0});
      const context={...base,id:randomUUID(),operation:'sign',accountIndex:1,from:childOne.address,to,asset,amountAtomic:'100',unsigned:tx.unsignedSerialized,unsignedHash:tx.unsignedHash,maxFeeAtomic:'70000000000000'};
      if(to===child.address)assert.ok((await execute(context)).signedTransaction);
      else await assert.rejects(execute(context),{code:'CHILD_DESTINATION_RESTRICTED'});
    }
  }
  const cancelled = { ...base, id: randomUUID(), operation: 'derive', accountIndex: 1 };
  await assert.rejects(signer.lookup(cancelled, true));
  now = base.expiresAt + 120001;
  assert.equal((await signer.lookup(cancelled, true)).status, 'cancelled');
  await assert.rejects(execute(cancelled));
});

test('approval continues automatically, saves signed bytes before broadcast and releases nonce only with final receipt', async t => {
  const db = await database('business'), privateDb = await database('authority');
  t.after(async () => { await db.close(); await privateDb.close(); });
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)', [networkId, chainId, genesis]);
  await privateDb.query('INSERT INTO evm_authority_instance(network_id,chain_id) VALUES($1,$2)', [networkId, chainId]);
  const wallet = Wallet.createRandom(), to = Wallet.createRandom().address.toLowerCase(), rootId = randomUUID(), accountId = randomUUID();
  const native = assetId(networkId);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','tBNB',18,true)", [networkId,native]);
  await db.query("INSERT INTO evm_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Test','active')", [networkId,rootId]);
  await db.query("INSERT INTO evm_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,0,$4)", [networkId,accountId,rootId,wallet.address.toLowerCase()]);
  await db.query("INSERT INTO evm_policies(network_id,tenant_id,asset_id,enabled,frozen,max_amount,daily_limit,max_fee) VALUES($1,'1',$2,true,false,1000000000000000000,3000000000000000000,1000000000000000)", [networkId,native]);
  await db.query("INSERT INTO evm_destinations(network_id,tenant_id,address,label,status,created_by,approved_by) VALUES($1,'1',$2,'Test','active','admin1','admin2')", [networkId,to]);
  let receipt = null, broadcasts = 0;
  const rpc = { verifyNetworkIdentity: async () => true, estimate: async ({ asset, amountAtomic }) => {
    const tx = Transaction.from({ to, value: BigInt(amountAtomic), chainId: 56n, nonce: 0, gasLimit: 21000n, gasPrice: 1000000000n, type: 0 });
    return { unsigned: tx.unsignedSerialized, unsignedHash: tx.unsignedHash, nonce: 0, maxFeeAtomic: '21000000000000' };
  }, receipt: async () => receipt, finalizedHeight: async () => 100n,
  call: async () => ({ hash: genesis }), broadcast: async raw => {
    broadcasts++;
    const row = (await db.query('SELECT signed_tx FROM evm_withdrawals')).rows[0];
    assert.equal(row.signed_tx, raw, 'signed bytes must commit before broadcast');
    throw Error('network timeout after acceptance');
  } };
  const keys = generateKeyPairSync('ed25519'), authority = createEvmAuthority({ db: privateDb, networkId, privateKey: keys.privateKey, rpc });
  const results = new Map(), signer = { lookup: async ctx => results.has(ctx.id) ? { status:'completed',result:results.get(ctx.id) } : { status:'not_found' }, execute: async (ctx, cap) => {
    verifyCapability(keys.publicKey, cap, ctx);
    const tx = Transaction.from(ctx.unsigned), raw = await wallet.signTransaction(tx.toJSON());
    const result = { signedTransaction: raw, hash: Transaction.from(raw).hash }; results.set(ctx.id,result); return result;
  } };
  const engine = createEvmEngine({ db, networkId, rpc, executionEnabled: true }), worker = createEvmWorker({ db, engine, signer, authority, authorize:async()=>true });
  for(const kind of ['api','worker','reviewer'])await db.query(`CREATE ROLE evm_bsc_mainnet_${kind}`);
  await db.query('CREATE DATABASE blackchin_evm_bsc_mainnet');
  await db.exec(grants(networkId,'business'));
  await db.query('SET ROLE evm_bsc_mainnet_api');
  const input = { accountId, assetId:native, to, amount:'0.001' };
  const pending = await engine.submit('1','test-001',input);
  assert.equal((await engine.submit('1','test-001',input)).replayed,true);
  await assert.rejects(engine.submit('1','test-001',{ ...input,amount:'0.002' }));
  await assert.rejects(engine.submit('2','test-001',input));
  await db.query('RESET ROLE');await db.query('SET ROLE evm_bsc_mainnet_worker');
  await worker.withdrawals(); assert.equal(broadcasts,0);
  const queued = (await authority.list()).items[0];
  await authority.review({ id:queued.id,tenantId:'1',action:'approve',reviewer:'admin2',expiresAt:new Date(Date.now()+300000).toISOString() });
  const revokedWorker=createEvmWorker({db,engine,signer,authority,authorize:async()=>false});
  await assert.rejects(revokedWorker.withdrawals(),error=>error.code==='REQUESTER_AUTHORIZATION_REVOKED');
  assert.equal(broadcasts,0);assert.equal(results.size,0);
  await worker.withdrawals(); assert.equal(broadcasts,1);
  assert.equal((await engine.withdrawal('1','test-001')).status,'under_review');
  assert.equal((await db.query('SELECT released_at FROM evm_nonce_reservations')).rows[0].released_at,null);
  const row = (await db.query('SELECT * FROM evm_withdrawals')).rows[0];
  receipt = { transactionHash:row.tx_hash,blockNumber:'0x10',blockHash:genesis,status:'0x1',gasUsed:'0x5208',effectiveGasPrice:'0x3b9aca00' };
  await worker.withdrawals();
  assert.equal((await engine.withdrawal('1','test-001')).status,'completed');
  assert.ok((await db.query('SELECT released_at FROM evm_nonce_reservations')).rows[0].released_at);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM evm_outbox WHERE event_type='withdrawal.completed'")).rows[0].count,1);
  await worker.withdrawals(); assert.equal(broadcasts,1);
});

test('tenant wallet setup is automatically authorized with live scope checks; transfers still require review',async t=>{
  const db=await database('business'),privateDb=await database('authority');
  t.after(async()=>{await db.close();await privateDb.close();});
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,chainId,genesis]);
  await privateDb.query('INSERT INTO evm_authority_instance(network_id,chain_id) VALUES($1,$2)',[networkId,chainId]);
  const keys=generateKeyPairSync('ed25519'),rpc={verifyNetworkIdentity:async()=>true};
  let authorized=true,checks=0,executions=0;
  const authorize=async context=>{checks++;assert.equal(context.requester.credentialId,'7');return authorized;};
  const proof=createWalletSetupProof('ab'.repeat(32));
  const authority=createEvmAuthority({db:privateDb,business:db,networkId,privateKey:keys.privateKey,rpc,authorizeSetup:authorize,verifySetup:proof.verify});
  const requester={kind:'tenant',tenantId:'1',credentialId:'7',scopes:['wallets:write']};
  const engine=createEvmEngine({db,networkId,rpc,executionEnabled:true,autoTenantSetup:true,certifySetup:proof.issue});
  const results=new Map(),childAddress=Wallet.createRandom().address.toLowerCase();
  const signer={lookup:async context=>results.has(context.id)?{status:'completed',result:results.get(context.id)}:{status:'not_found'},execute:async(context,capability)=>{
    verifyCapability(keys.publicKey,capability,context);executions++;
    const result=context.operation==='create'?{rootId:context.rootId,firstAddress:childAddress}:{address:childAddress};
    results.set(context.id,result);return result;
  }};
  const worker=createEvmWorker({db,engine,signer,authority,authorize});
  const created=await engine.createRoot('1',{label:'Automatic API HD'},requester);
  assert.equal(created.requiresAuthorityApproval,false);assert.equal(created.status,'processing');
  await worker.setup();
  assert.equal((await engine.roots('1')).items[0].status,'active');
  const derived=await engine.derive('1',created.rootId,1,requester);
  assert.equal(derived.requiresAuthorityApproval,false);
  await worker.setup();
  assert.equal((await engine.accounts('1',created.rootId)).items[0].account_index,0);
  assert.equal(executions,2);
  const audit=(await privateDb.query('SELECT * FROM evm_authority_audit')).rows;
  assert.equal(audit.length,2);assert.ok(audit.every(row=>row.action==='automatic_wallet_setup'&&row.reviewer==='tenant_credential:7'));
  await worker.setup();assert.equal(executions,2);
  const blocked=await engine.createRoot('1',{label:'Revoked credential'},requester);
  authorized=false;
  await assert.rejects(worker.setup(),error=>error.code==='REQUESTER_AUTHORIZATION_REVOKED');
  assert.equal(executions,2);
  const context=(await db.query('SELECT context FROM evm_operations WHERE id=$1',[blocked.operationId])).rows[0].context;
  authorized=true;
  await assert.rejects(authority.grant({...context,rootId:randomUUID()}),error=>error.code==='WALLET_SETUP_PROOF_REJECTED');
  const forged={...context,id:randomUUID()};forged.setupProof=proof.issue(forged);
  await assert.rejects(authority.grant(forged),error=>error.code==='AUTHORITY_CONTEXT_CONFLICT');
  const dashboard=await engine.createRoot('1',{label:'Dashboard remains manual'},{kind:'dashboard',role:'admin',userId:'1'});
  const dashboardContext=(await db.query('SELECT context FROM evm_operations WHERE id=$1',[dashboard.operationId])).rows[0].context;
  await authority.enqueue(dashboardContext);
  assert.equal((await authority.grant(dashboardContext)).status,'pending');
  const transfer={...context,id:randomUUID(),operation:'sign'};
  await authority.enqueue(transfer);
  const before=checks;
  assert.equal((await authority.grant(transfer)).status,'pending');assert.equal(checks,before);
  assert.equal((await privateDb.query('SELECT count(*)::int AS count FROM evm_authority_audit')).rows[0].count,2);
});
