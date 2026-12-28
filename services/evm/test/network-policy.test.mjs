import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {createNetworkPolicy,valueUsd} from '../network-policy.mjs';
import {createUsdPrices} from '../usd-prices.mjs';
import {createEvmEngine} from '../engine.mjs';
const networkId='bsc-mainnet',native={id:networkId+':native',kind:'native',symbol:'BNB',decimals:18},token={id:networkId+':erc20:0x'+'b'.repeat(40),kind:'erc20',symbol:'USDT',decimals:6,contract_address:'0x'+'b'.repeat(40)},genesis='0x'+'a'.repeat(64);
test('USD valuation rounds dust upward and keeps 18/9/6 decimal token amounts exact',()=>{
 assert.equal(valueUsd('1000000000000000000',18,{priceE8:'41800000000'}),'418000000');
 assert.equal(valueUsd('1000000',6,{priceE8:'99900000'}),'999000');
 assert.equal(valueUsd('1',18,{priceE8:'41800000000'}),'1');
 assert.equal(valueUsd('1',9,{priceE8:'100000000'}),'1');
});
test('pricing binds the BSC contract, caches fresh quotes and fails closed on stale/missing prices',async()=>{
 let now=1800000000000,calls=0,stale=false;const contract='0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';
 const quote=createUsdPrices({networkId,now:()=>now,fetchImpl:async(url)=>{calls++;assert.equal(url.searchParams.get('contract_addresses'),contract);return {ok:true,json:async()=>({[contract]:{usd:418,last_updated_at:Math.floor(now/1000)-(stale?301:0)}})};}});
 assert.equal((await quote(native)).priceE8,'41800000001');await quote(native);assert.equal(calls,1);
 now+=61000;stale=true;await assert.rejects(quote(native),{code:'USD_PRICE_UNAVAILABLE'});
 const missing=createUsdPrices({networkId,fetchImpl:async()=>({ok:true,json:async()=>({})})});await assert.rejects(missing(token),{code:'USD_PRICE_UNAVAILABLE'});
});
async function database(){const pg=new PGlite();await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));await pg.exec(await readFile(new URL('../sql/002_network_usd_policy.sql',import.meta.url),'utf8'));const query=(sql,params)=>sql.includes('pg_advisory_xact_lock')?Promise.resolve({rows:[]}):pg.query(sql,params);return {query,connect:async()=>({query,release(){}}),close:()=>pg.close()};}
for(const selected of [{id:'polygon-mainnet',symbol:'POL',chain:'137'},{id:'bsc-mainnet',symbol:'BNB',chain:'56'},{id:'ethereum-mainnet',symbol:'ETH',chain:'1'}])test(selected.id+': one USD policy aggregates native currency and USDT, preserves reservations on replay, and releases failed payments',async()=>{
 const networkId=selected.id,native={id:networkId+':native',kind:'native',symbol:selected.symbol,decimals:18},token={id:networkId+':erc20:0x'+'b'.repeat(40),kind:'erc20',symbol:'USDT',decimals:6,contract_address:'0x'+'b'.repeat(40)};
 const db=await database();try{
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,selected.chain,genesis]);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native',$3,18,true)",[networkId,native.id,selected.symbol]);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20','USDT',6,$3,$4,true)",[networkId,token.id,token.contract_address,genesis]);
  const root=randomUUID(),accounts=[randomUUID(),randomUUID()],to='0x'+'1'.repeat(40),external='0x'+'c'.repeat(40);
  await db.query("INSERT INTO evm_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Root','active')",[networkId,root]);
  for(let i=0;i<2;i++)await db.query("INSERT INTO evm_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,$4,$5)",[networkId,accounts[i],root,i,'0x'+String(i+1).repeat(40)]);
  await db.query("INSERT INTO evm_destinations(network_id,tenant_id,address,label,created_by,status) VALUES($1,'1',$2,'test','first','active')",[networkId,to]);
  await db.query("INSERT INTO evm_destinations(network_id,tenant_id,address,label,created_by,status) VALUES($1,'1',$2,'external','first','active')",[networkId,external]);
  const policy=createNetworkPolicy({db,networkId,quotePrice:async a=>({priceE8:a.kind==='native'?'40000000000':'100000000',source:'test',timestamp:Date.now(),contract:a.contract_address??'native'})});
  assert.equal((await policy.configure('second',{tenantId:'1',maxSingleUsd:'100',dailyLimitUsd:'100',maxFeeAtomic:'10000',expectedVersion:0,frozen:false})).frozen,true);
  await policy.configure('second',{tenantId:'1',maxSingleUsd:'100',dailyLimitUsd:'100',maxFeeAtomic:'10000',expectedVersion:1,frozen:false});
  const rpc={estimate:async()=>({unsigned:'0x',unsignedHash:genesis,maxFeeAtomic:'1000',nonce:0}),verifyNetworkIdentity:async()=>true};
  const engine=createEvmEngine({db,networkId,rpc,networkPolicy:policy,executionEnabled:true});
  const first=await engine.submit('1','bnb-1',{accountId:accounts[0],assetId:native.id,to:external,amount:'0.2'}); // $80
  assert.equal(first.usdValue,'80');
  assert.equal((await engine.submit('1','bnb-1',{accountId:accounts[0],assetId:native.id,to:external,amount:'0.2'})).replayed,true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM evm_usd_reservations')).rows[0].n,1);
  await assert.rejects(engine.submit('1','usdt-1',{accountId:accounts[1],assetId:token.id,to,amount:'21'}),{code:'DAILY_USD_LIMIT_EXCEEDED'});
  const second=await engine.submit('1','usdt-2',{accountId:accounts[1],assetId:token.id,to,amount:'20'});assert.equal(second.usdValue,'20');
  const rows=(await db.query('SELECT * FROM evm_withdrawals')).rows;assert.equal(await policy.authorize(db,rows[0]),true);
  await policy.configure('second',{tenantId:'1',maxSingleUsd:'100',dailyLimitUsd:'100',maxFeeAtomic:'10000',expectedVersion:2,frozen:true});assert.equal(await policy.authorize(db,rows[0]),false);
  await assert.rejects(policy.configure('second',{tenantId:'1',maxSingleUsd:'100',dailyLimitUsd:'100',maxFeeAtomic:'10000',expectedVersion:2,frozen:false}),{code:'POLICY_VERSION_CONFLICT'});
  await policy.configure('second',{tenantId:'1',maxSingleUsd:'100',dailyLimitUsd:'100',maxFeeAtomic:'10000',expectedVersion:3,frozen:false});
  await db.query("UPDATE evm_withdrawals SET status='failed' WHERE id=$1",[first.id]);
  await db.query('UPDATE evm_nonce_reservations SET released_at=now() WHERE withdrawal_id=$1',[first.id]);
  const again=await engine.submit('1','bnb-3',{accountId:accounts[0],assetId:native.id,to:external,amount:'0.2'});assert.equal(again.usdValue,'80');
  await assert.rejects(db.query('UPDATE evm_usd_reservations SET usd_micro=1'),/Append-only/);
 }finally{await db.close();}
});
