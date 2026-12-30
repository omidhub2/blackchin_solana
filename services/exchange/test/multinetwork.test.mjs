import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {createExchangeChildren} from '../children.mjs';

test('all six Exchange adapters expose catalogs and allocate/reuse only the selected network account',{skip:!process.env.EXCHANGE_TEST_DATABASE_URL},async()=>{
 const url=new URL(process.env.EXCHANGE_TEST_DATABASE_URL);assert.equal(url.hostname,'127.0.0.1');assert.match(url.pathname,/_local$/);
 const db=new pg.Pool({connectionString:url.href,max:3}),user={id:randomUUID(),status:'active',auth_version:1,mfa_verified:true};
 const definitions=[['bsc-mainnet','BNB',18],['ethereum-mainnet','ETH',18],['polygon-mainnet','POL',18],['solana-mainnet','SOL',9],['tron-mainnet','TRX',6],['ton-mainnet','GRAM',9]];
 const roots=Object.fromEntries(definitions.map(([id])=>[id,id==='solana-mainnet'?'123':randomUUID()]));
 const accountIds=Object.fromEntries(definitions.map(([id])=>[id,randomUUID()]));let posts=0,badBalance=false;
 const address=id=>id==='solana-mainnet'?'7UpvQW8PuEx1JUAPMjwejRDjiprZ2h8J2odzga5crjyY':id==='ton-mainnet'?'0:'+'1'.repeat(64):id==='tron-mainnet'?'T'+'1'.repeat(33):'0x'+String(definitions.findIndex(([n])=>n===id)+1).repeat(40);
 const core={request:async(method,path,options)=>{
  const network=path.startsWith('/networks/')?path.split('/')[2]:'solana-mainnet';const def=definitions.find(([id])=>id===network);assert.ok(def);
  if(method==='POST'){
   assert.equal(path,(network==='solana-mainnet'?'':'/networks/'+network)+'/hd-wallets/'+roots[network]+'/accounts');assert.deepEqual(options.body,{count:1});posts++;
   return network==='solana-mainnet'?{hdWalletId:'123',accounts:[{accountIndex:1}]}:{rootId:roots[network],operations:[{operationId:randomUUID(),accountIndex:1}]};
  }
  if(path.includes('/hd-wallets/123/accounts/1'))return {id:accountIds[network],hdWalletId:'123',accountIndex:1,publicKey:address(network),network:'mainnet-beta',status:'active'};
  if(path.includes('/accounts?rootId='))return {items:[{id:accountIds[network],network_id:network,tenant_id:'2',root_id:roots[network],account_index:'1',address:address(network),status:'active'}]};
  if(path.endsWith('/assets'))return {items:[{id:network+':native',network_id:network,enabled:true,symbol:def[1],decimals:def[2],kind:'native'}]};
  if(network==='solana-mainnet')return path.endsWith('/usdt-balance')?{publicKey:address(network),network:'mainnet-beta',mint:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',decimals:6,symbol:'USDT',amountAtomic:'2000000'}:{publicKey:address(network),network:'mainnet-beta',lamports:'1000000000'};
  if(path.includes('/balance?assetId='))return {networkId:badBalance?'other-mainnet':network,accountId:accountIds[network],assetId:network+':native',symbol:def[1],decimals:def[2],amountAtomic:'1'+'0'.repeat(def[2])};
  throw Error('Unexpected mock core request');
 }};
 try{
  await db.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Network test','not-a-password','not-a-recovery','active')",[user.id,user.id+'@example.invalid']);
  const adapter=createExchangeChildren({db,auth:{consumeMfa:async()=>{throw Error('Unexpected additional MFA consumption')}},core,config:{coreTenantId:'2',roots}});
  const catalog=await adapter.networkCatalog();assert.equal(catalog.items.length,6);assert.ok(catalog.items.every(n=>n.rootConfigured));
  for(const [id]of definitions){const data=await adapter.assets(user,id);assert.equal(data.networkId,id);assert.ok(data.items.length>0)}assert.equal(posts,0,'Catalog reads cannot allocate accounts');
  for(const [id]of definitions){
   const result=await adapter.depositAddress(user,{networkId:id});assert.equal(result.state,'completed');assert.equal(result.account.networkId,id);
   const balance=await adapter.accountAssets(user,result.account.id,id);assert.equal(balance.items[0].amount,'1');
   if(id==='solana-mainnet')assert.equal(balance.items[1].amount,'2');
   const again=await adapter.depositAddress(user,{networkId:id});assert.equal(again.account.id,result.account.id);
   await assert.rejects(adapter.accountAssets({...user,id:randomUUID()},result.account.id,id),{code:'NOT_FOUND'});
  }
  assert.equal(posts,6);
  await assert.rejects(adapter.assets(user,'solana-devnet'));
  badBalance=true;const owned=(await adapter.overview(user,'ethereum-mainnet')).accounts[0];const rejected=await adapter.accountAssets(user,owned.id,'ethereum-mainnet');assert.equal(rejected.items[0].amount,null,'Foreign network data cannot be attributed to the customer');
 }finally{
  await db.query('DELETE FROM exchange_child_accounts WHERE user_id=$1',[user.id]);await db.query('DELETE FROM exchange_child_requests WHERE user_id=$1',[user.id]);await db.query('DELETE FROM walwel_users WHERE id=$1',[user.id]);await db.end();
 }
});
