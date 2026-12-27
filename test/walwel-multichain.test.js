import {createWalwelTransferProof} from '../src/infrastructure/security/walwel-transfer-proof.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createMultichainWallets} from '../apps/walwel/server/multichain.mjs';
import {createWalwelWallets} from '../apps/walwel/server/wallets.mjs';
import {walletNetworks} from '../apps/walwel/shared/networks.mjs';
import {parseAtomic} from '../src/core/networks/amounts.js';

async function fixture(t){
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec(await readFile(new URL('../apps/walwel/server/schema.sql',import.meta.url),'utf8'));
 const a={id:randomUUID(),auth_version:'1'},b={id:randomUUID(),auth_version:'1'};
 for(const [i,u]of [a,b].entries())await pg.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Test','password-fixture','recovery-fixture','active')",[u.id,'user'+i+'@example.com']);
 const solRoot=randomUUID(),solAccount=randomUUID();
 await pg.query("INSERT INTO walwel_roots(id,user_id,label,chain,network,core_hd_id,state) VALUES($1,$2,'Solana original','solana','mainnet-beta','1','active')",[solRoot,a.id]);
 await pg.query("INSERT INTO walwel_accounts(id,root_id,user_id,chain,network,public_key,account_index) VALUES($1,$2,$3,'solana','mainnet-beta','E65AeeGhoAuyPnSD1Sz5tjWT89XKTm48EH7LRbo1kSv6',0)",[solAccount,solRoot,a.id]);
 const before=(await pg.query('SELECT id,root_id,public_key,account_index FROM walwel_accounts')).rows;
 await pg.exec('CREATE ROLE walwel_runtime');await pg.exec(await readFile(new URL('../apps/walwel/server/002_multichain.sql',import.meta.url),'utf8'));
 assert.deepEqual((await pg.query('SELECT id,root_id,public_key,account_index FROM walwel_accounts WHERE id=$1',[solAccount])).rows,before);
 const query=async(sql,params)=>{const r=await pg.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
 const db={query,connect:async()=>({query,release(){}})},roots=[],accounts=[],payments=new Map(),calls=[];let mfa=0,ambiguousCreate=false,ambiguousDerive=false;
 const auth={consumeMfa:async(_client,_user,code)=>{if(code!=='123456')throw Object.assign(Error('Invalid code'),{code:'INVALID_MFA',statusCode:401});return ++mfa;}};
 const assetRows=n=>[{network_id:n.id,id:n.id+':native',symbol:n.symbol,kind:'native',decimals:n.decimals,enabled:true},{network_id:n.id,id:n.id+':token:usdt',symbol:'USDT',kind:n.family==='ton'?'jetton':n.family==='tron'?'trc20':'erc20',decimals:6,contract_address:n.family==='ton'?'0:'+'b'.repeat(64):n.family==='tron'?'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t':'0x'+'b'.repeat(40),enabled:true}];
 const core={request:async(method,path,options={})=>{
  calls.push({method,path,body:options.body,key:options.idempotencyKey,proof:options.proof});
  if(path.startsWith('/wallets/')&&path.endsWith('/usdt-balance'))return {network:'mainnet-beta',publicKey:path.split('/')[2],mint:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',symbol:'USDT',decimals:6,amountAtomic:'12345678901234567'};
  if(path.startsWith('/wallets/')&&path.endsWith('/balance'))return {network:'mainnet-beta',publicKey:path.split('/')[2],lamports:'16572750'};
  if(path==='/withdrawals/estimate')return {network:'mainnet-beta',from:options.body.fromPublicKey,to:options.body.toPublicKey,amountLamports:parseAtomic(options.body.amountSol,9),sufficientBalance:true,estimatedFeeSol:'0.000005',amountSol:options.body.amountSol};
  const url=new URL('http://core'+path),segments=url.pathname.split('/'),n=walletNetworks.find(n=>n.id===segments[2]);if(!n)throw Error('Unexpected legacy core access');const route='/'+segments.slice(3).join('/'),body=options.body;
  if(route==='/health')return {networkId:n.id,chainId:n.chainId,ready:true,executionReady:true,withdrawalsEnabled:true};
  if(route==='/assets')return {items:assetRows(n)};
  if(route==='/hd-wallets'&&method==='POST'){const r={id:randomUUID(),owner_id:body.ownerId,tenant_id:'2',network_id:n.id,status:'active',kind:body.kind,next_index:0};roots.push(r);if(ambiguousCreate){ambiguousCreate=false;throw Object.assign(Error(),{code:'CORE_OUTCOME_UNKNOWN'});}return {rootId:r.id,operationId:randomUUID()};}
  if(route==='/hd-wallets')return {items:roots.filter(r=>r.network_id===n.id)};
  if(route.startsWith('/hd-wallets/')&&route.endsWith('/accounts')){const root=roots.find(r=>r.id===segments[4]&&r.network_id===n.id);assert.ok(root);const index=root.next_index++;const digit=(roots.filter(r=>r.network_id===n.id).indexOf(root)*4+index+1).toString(16);const id=randomUUID();accounts.push({network_id:n.id,tenant_id:'2',id,root_id:root.id,account_index:String(index),address:n.family==='ton'?'0:'+digit.repeat(64):n.family==='tron'?'T'+digit.repeat(33):'0x'+digit.repeat(40),status:'active'});if(ambiguousDerive){ambiguousDerive=false;throw Object.assign(Error(),{code:'CORE_OUTCOME_UNKNOWN'});}return {rootId:root.id,operations:[{operationId:randomUUID(),accountIndex:index}]};}
  if(route==='/accounts')return {items:accounts.filter(a=>a.network_id===n.id&&a.root_id===url.searchParams.get('rootId'))};
  if(route.startsWith('/accounts/')&&route.endsWith('/balance')){const selected=assetRows(n).find(a=>a.id===url.searchParams.get('assetId'));return {networkId:n.id,accountId:segments[4],assetId:selected.id,symbol:selected.symbol,decimals:selected.decimals,amountAtomic:'1000000'};}
  if(route==='/withdrawals/estimate'){const selected=assetRows(n).find(a=>a.id===body.assetId);return {networkId:n.id,assetId:selected.id,symbol:selected.symbol,decimals:selected.decimals,amountAtomic:parseAtomic(body.amount,selected.decimals),maxFeeAtomic:'10000'};}
  if(route==='/withdrawals'&&method==='POST'){const p={id:randomUUID(),networkId:n.id,idempotencyKey:options.idempotencyKey,accountId:body.accountId,assetId:body.assetId,to:body.to,amountAtomic:parseAtomic(body.amount,assetRows(n).find(a=>a.id===body.assetId).decimals),status:'awaiting_authority',hash:null};payments.set(n.id+':'+options.idempotencyKey,p);return p;}
  if(route.startsWith('/withdrawals/')){const p=payments.get(n.id+':'+decodeURIComponent(segments[4]));if(!p)throw Object.assign(Error(),{code:'WITHDRAWAL_NOT_FOUND',statusCode:404});return p;}
  if(route==='/deposits')return {items:accounts.map(a=>({network_id:a.network_id,tenant_id:a.tenant_id,account_id:a.id,asset_id:n.id+':native',amount_atomic:'1000000',tx_hash:['ton','tron'].includes(n.family)?'a'.repeat(64):'0x'+'a'.repeat(64),status:'confirmed',created_at:new Date().toISOString()}))};
  if(route==='/withdrawals')return {items:[...payments.values()]};throw Error('Unexpected core route '+method+' '+route);
 }};
 const legacy=createWalwelWallets({db,core,auth,proofCodec:{issue:()=> 'fixture-proof'},tenantId:'2',network:'mainnet-beta',executionEnabled:true});
 const wallets=createMultichainWallets({db,core,auth,legacy,transferProofCodec:createWalwelTransferProof({key:Buffer.alloc(32,7),tenantId:'2'}),tenantId:'2',network:'mainnet-beta',executionEnabled:true});
 return {pg,db,a,b,wallets,calls,roots,accounts,payments,solAccount,mfa:()=>mfa,ambiguity:create=>{if(create)ambiguousCreate=true;else ambiguousDerive=true;}};
}

test('enabling additional networks retains Solana balance/prepare and rejects cross-asset fallback before core access',async t=>{
 const f=await fixture(t);const data=await f.wallets.overview(f.a,'solana-mainnet');assert.equal(data.accounts[0].balanceAtomic,'16572750');
 const count=f.calls.length;await assert.rejects(f.wallets.prepare(f.a,{networkId:'solana-mainnet',accountId:f.solAccount,assetId:'polygon-mainnet:token:usdt',to:'x',amount:'1'}),{code:'ASSET_NOT_FOUND'});assert.equal(f.calls.length,count);
 const prepared=await f.wallets.prepare(f.a,{networkId:'solana-mainnet',accountId:f.solAccount,assetId:'solana-mainnet:native',to:'6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot',amount:'0.0001'});
 assert.equal(prepared.estimate.amountLamports,'100000');
});

test('Walwel multichain schema preserves Solana, permits equal addresses on different networks and isolates token preferences',async t=>{
 const f=await fixture(t);const bsc=await f.wallets.createRoot(f.a,{networkId:'bsc-mainnet',label:'BNB wallet',totp:'123456'});assert.equal(bsc.state,'completed');
 const eth=await f.wallets.createRoot(f.a,{networkId:'ethereum-mainnet',label:'ETH wallet',totp:'123456'});assert.equal(eth.state,'completed');
 const first=await f.wallets.overview(f.a,'bsc-mainnet'),second=await f.wallets.overview(f.a,'ethereum-mainnet');assert.equal(first.accounts.length,1);assert.equal(second.accounts.length,1);assert.equal(first.accounts[0].address,second.accounts[0].address);assert.notEqual(first.accounts[0].id,second.accounts[0].id);
 await f.wallets.setAssetVisibility(f.a,{networkId:'bsc-mainnet',assetId:'bsc-mainnet:token:usdt',visible:false});
 assert.equal((await f.wallets.assets(f.a,'bsc-mainnet')).items.find(a=>a.symbol==='USDT').visible,false);
 assert.equal((await f.wallets.assets(f.b,'bsc-mainnet')).items.find(a=>a.symbol==='USDT').visible,true);
 assert.equal((await f.wallets.assets(f.a,'ethereum-mainnet')).items.find(a=>a.symbol==='USDT').visible,true);
 const privileges=(await f.pg.query("SELECT has_schema_privilege('walwel_runtime','public','CREATE') AS ddl,has_table_privilege('walwel_runtime','walwel_asset_preferences','UPDATE') AS preferences")).rows[0];assert.deepEqual(privileges,{ddl:false,preferences:true});
});

test('BNB, Ethereum, TRON and Polygon bind wallet setup, balances, MFA and transfer outcomes to the owner and network',async t=>{
 const f=await fixture(t);
 for(const n of walletNetworks.filter(n=>n.family!=='solana')){
  const created=await f.wallets.createRoot(f.a,{networkId:n.id,label:n.name,totp:'123456'});assert.equal(created.state,'completed');
  const overview=await f.wallets.overview(f.a,n.id),account=overview.accounts[0];assert.equal(account.index,0);assert.equal(overview.accounts.length,1);
  const before=f.calls.length;await assert.rejects(f.wallets.accountAssets(f.b,account.id,n.id),{code:'NOT_FOUND'});await assert.rejects(f.wallets.accountAssets(f.a,account.id,'solana-mainnet'),{code:'NETWORK_MISMATCH'});assert.equal(f.calls.length,before);
  const tokens=await f.wallets.accountAssets(f.a,account.id,n.id);assert.equal(tokens.items.find(a=>a.symbol==='USDT').amount,'1');
  const to=n.family==='ton'?'0:'+'3'.repeat(64):n.family==='tron'?'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t':'0x'+'3'.repeat(40);
  const prepared=await f.wallets.prepare(f.a,{networkId:n.id,accountId:account.id,assetId:n.id+':token:usdt',to,amount:'0.000001'});assert.equal(prepared.estimate.amountAtomic,'1');assert.equal(prepared.estimate.nativeSymbol,n.symbol);assert.ok(!('unsigned' in prepared.estimate));
  await assert.rejects(f.wallets.confirm(f.a,prepared.id,'wrong',n.id),{code:'INVALID_MFA'});
  await assert.rejects(f.wallets.confirm(f.b,prepared.id,'123456',n.id),{code:'NOT_FOUND'});
  const r=await f.wallets.confirm(f.a,prepared.id,'123456',n.id);assert.equal(r.state,'under_review');assert.equal(r.status,'awaiting_authority');
  await f.wallets.confirm(f.a,prepared.id,'123456',n.id);assert.equal(f.calls.filter(c=>c.method==='POST'&&c.path==='/networks/'+n.id+'/withdrawals').length,1);
  const paid=f.payments.get(n.id+':walwel:'+prepared.id);paid.status=n.family==='ton'?'confirmed':'completed';paid.hash=['ton','tron'].includes(n.family)?'a'.repeat(64):'0x'+'a'.repeat(64);
  const final=await f.wallets.action(f.a,prepared.id,n.id);assert.equal(final.state,'completed');assert.equal(final.result.hash,paid.hash);assert.ok(final.result.explorerUrl.startsWith(n.explorer));
  paid.accountId=randomUUID();await f.pg.query("UPDATE walwel_actions SET state='under_review' WHERE id=$1",[prepared.id]);assert.equal((await f.wallets.action(f.a,prepared.id,n.id)).state,'under_review','mismatched payment evidence cannot finalize or unlock this request');
 }
});

test('uncertain setup is reconciled with its original root and Child without repeating create or derive',async t=>{
 const f=await fixture(t);f.ambiguity(true);
 const created=await f.wallets.createRoot(f.a,{networkId:'polygon-mainnet',label:'Original root',totp:'123456'});assert.equal(created.state,'under_review');
 await f.wallets.reconcilePending();assert.equal((await f.wallets.action(f.a,created.id,'polygon-mainnet')).state,'completed');
 const overview=await f.wallets.overview(f.a,'polygon-mainnet');assert.equal(overview.roots.length,1);assert.equal(overview.accounts.length,1);
 assert.equal(f.calls.filter(c=>c.method==='POST'&&c.path==='/networks/polygon-mainnet/hd-wallets').length,1);
 f.ambiguity(false);const child=await f.wallets.createAccount(f.a,overview.roots[0].id,{networkId:'polygon-mainnet',totp:'123456'});assert.equal(child.state,'under_review');
 await f.wallets.reconcilePending();assert.equal((await f.wallets.action(f.a,child.id,'polygon-mainnet')).state,'completed');
 assert.deepEqual((await f.wallets.overview(f.a,'polygon-mainnet')).accounts.map(a=>a.index),[0,1]);
 assert.equal(f.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/accounts')).length,2);
 const activity=await f.wallets.activity(f.a,overview.accounts[0].id,'polygon-mainnet');assert.equal(activity.items.length,1);
});


test('Solana USDT balances preserve atomic precision, owner access and token visibility',async t=>{
 const f=await fixture(t);
 const result=await f.wallets.accountAssets(f.a,f.solAccount,'solana-mainnet');
 const token=result.items.find(a=>a.symbol==='USDT');
 assert.equal(token.amountAtomic,'12345678901234567');
 assert.equal(token.amount,'12345678901.234567');
 assert.equal(token.transferSupported,false);
 await assert.rejects(f.wallets.accountAssets(f.b,f.solAccount,'solana-mainnet'),{code:'NOT_FOUND'});
 await f.wallets.setAssetVisibility(f.a,{networkId:'solana-mainnet',assetId:token.id,visible:false});
 assert.equal((await f.wallets.assets(f.a,'solana-mainnet')).items.find(a=>a.symbol==='USDT').visible,false);
 assert.equal((await f.wallets.assets(f.b,'solana-mainnet')).items.find(a=>a.symbol==='USDT').visible,true);
 await assert.rejects(f.wallets.prepare(f.a,{networkId:'solana-mainnet',accountId:f.solAccount,assetId:token.id,amount:'1'}),{code:'ASSET_NOT_FOUND'});
});


test('One HD wallet per user and network blocks duplicates before MFA and core calls, and permits children',async t=>{
 const f=await fixture(t);
 const before=f.calls.length,mfa=f.mfa();
 await assert.rejects(f.wallets.createRoot(f.a,{networkId:'solana-mainnet',label:'Second Solana',totp:'123456'}),{code:'HD_WALLET_EXISTS'});
 assert.equal(f.calls.length,before);assert.equal(f.mfa(),mfa);
 for(const network of walletNetworks.filter(n=>n.family!=='solana')){
  const first=await f.wallets.createRoot(f.a,{networkId:network.id,label:'First',totp:'123456'});
  const calls=f.calls.length,codes=f.mfa();
  await assert.rejects(f.wallets.createRoot(f.a,{networkId:network.id,label:'Second',totp:'123456'}),{code:'HD_WALLET_EXISTS'});
  assert.equal(f.calls.length,calls);assert.equal(f.mfa(),codes);
  await assert.rejects(f.wallets.createRoot(f.a,{networkId:network.id,label:'Bypass',kind:'hot',totp:'123456'}),{code:'HD_WALLET_EXISTS'});
  const child=await f.wallets.createAccount(f.a,first.rootId,{networkId:network.id,totp:'123456'});
  assert.equal(child.state,'completed');
  assert.equal((await f.wallets.overview(f.a,network.id)).accounts.length,2);
  assert.equal((await f.wallets.createRoot(f.b,{networkId:network.id,label:'Other user',totp:'123456'})).state,'completed');
 }
});
