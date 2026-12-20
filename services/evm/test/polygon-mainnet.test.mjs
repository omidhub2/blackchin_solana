import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeBytes32String} from 'ethers';
import {ERC20,assetId,Transaction} from '../domain.mjs';
import {createUsdPrices} from '../usd-prices.mjs';
import {createNetworkPolicy,valueUsd} from '../network-policy.mjs';
import {createEvmRpc} from '../rpc.mjs';
import {POLYGON_TOKENS,verifyPolygonTokens,configurePolygonTokens} from '../polygon-token-catalog.mjs';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('Polygon USD pricing uses Polygon WPOL/contract addresses and refuses BSC assets',async()=>{
 const now=1800000000000,seen=[];
 const pricing=createUsdPrices({networkId:'polygon-mainnet',now:()=>now,fetchImpl:async url=>{seen.push(String(url));assert.match(url.pathname,/token_price\/polygon-pos$/);const contract=url.searchParams.get('contract_addresses');return {ok:true,json:async()=>({[contract]:{usd:contract==='0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'?2000:1,last_updated_at:now/1000}})};}});
 const eth=await pricing({id:'polygon-mainnet:native',kind:'native'});assert.equal(eth.contract,'0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270');
 const usdc=POLYGON_TOKENS.find(t=>t.symbol==='USDC');assert.equal(usdc.decimals,6);
 const quote=await pricing({id:assetId('polygon-mainnet',usdc.contract),kind:'erc20',contract_address:usdc.contract});assert.equal(quote.networkId,'polygon-mainnet');
 assert.equal(valueUsd('1000000',6,{priceE8:'100000000'}),'1000000');
 await assert.rejects(pricing({id:'bsc-mainnet:native',kind:'native'}),{code:'USD_PRICE_NETWORK_MISMATCH'});
 assert.equal(createNetworkPolicy({db:{},networkId:'polygon-mainnet'}).mode,'network-usd');assert.equal(seen.length,2);
});
test('Polygon catalog verifies its own chain, all decimals and the full primary-provider token log filter',async()=>{
 await assert.rejects(verifyPolygonTokens({networkId:'bsc-mainnet'}),{code:'POLYGON_MAINNET_REQUIRED'});
 const filters=[];
 const rpc={networkId:'polygon-mainnet',verifyNetworkIdentity:async()=>true,inspectToken:async contract=>{const row=POLYGON_TOKENS.find(t=>t.contract===contract);return {...row,symbol:row.onChainSymbol??row.symbol,codeHash:'0x'+'a'.repeat(64)};},finalizedHeight:async()=>100n,call:async(method,params)=>{assert.equal(method,'eth_getLogs');filters.push(params[0]);return [];}};
 const verified=await verifyPolygonTokens(rpc);assert.equal(verified.length,20);assert.equal(filters.length,1);assert.equal(new Set(filters.flatMap(f=>f.address)).size,20);
 const usdt=verified.find(t=>t.symbol==='USDT');assert.equal(usdt.decimals,6);assert.equal(usdt.contract,'0xc2132d05d31c914a87c6611c10748aeb04b58e8f');
 let writes=0;await assert.rejects(configurePolygonTokens({connect:async()=>{writes++;throw Error('must not write');}},verified.map((t,i)=>i===0?{...t,contract:'0x55d398326f99059ff775485246999027b3197955'}:t),'test'),{code:'INVALID_TOKEN_CATALOG'});assert.equal(writes,0);
 await assert.rejects(verifyPolygonTokens({...rpc,inspectToken:async()=>({symbol:'USDC',decimals:18,codeHash:'0x'+'a'.repeat(64)})}),{code:'TOKEN_METADATA_MISMATCH'});
 assert.notEqual(POLYGON_TOKENS.find(t=>t.symbol==='USDC').contract,POLYGON_TOKENS.find(t=>t.symbol==='USDC.e').contract);
});

test('Polygon honors milestone finality, estimates live POL EIP1559 gas and rejects another chain',async()=>{
 const genesis='0x'+'a'.repeat(64);let chain='0x89',finalized='0x55';
 const rpc=createEvmRpc({networkId:'polygon-mainnet',url:'https://rpc.example',expectedGenesisHash:genesis,confirmations:20,fetchImpl:async(_url,options)=>{
  const b=JSON.parse(options.body);let result={eth_chainId:chain,eth_getBalance:'0xde0b6b3a7640000',eth_blockNumber:'0x64',eth_estimateGas:'0x5208',eth_getTransactionCount:'0x0',eth_maxPriorityFeePerGas:'0x60db88400'}[b.method];
  if(b.method==='eth_getBlockByNumber')result=b.params[0]==='finalized'?{number:finalized}: {hash:genesis,baseFeePerGas:'0x3b9aca00'};
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:b.id,result})};
 }});
 assert.equal(await rpc.finalizedHeight(),80n);finalized='0x40';assert.equal(await rpc.finalizedHeight(),64n);
 const estimate=await rpc.estimate({from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),asset:{kind:'native'},amountAtomic:'1'});
 const tx=Transaction.from(estimate.unsigned);assert.equal(tx.chainId,137n);assert.equal(tx.type,2);assert.equal(tx.maxPriorityFeePerGas,26000000000n);
 chain='0x38';await assert.rejects(rpc.verifyNetworkIdentity(),{code:'EVM_NETWORK_IDENTITY_MISMATCH'});
});
test('legacy bytes32 ERC20 name/symbol metadata is supported without relaxing chain identity',async()=>{
 const genesis='0x'+'a'.repeat(64),contract=POLYGON_TOKENS.find(t=>t.symbol==='WBTC').contract;
 const fetchImpl=async(_url,options)=>{const b=JSON.parse(options.body);let result;
  if(b.method==='eth_chainId')result='0x89';if(b.method==='eth_getBlockByNumber')result={hash:genesis};if(b.method==='eth_getCode')result='0x60006000';
  if(b.method==='eth_call'){const fn=['name','symbol','decimals'].find(name=>ERC20.encodeFunctionData(name)===b.params[0].data);result=fn==='decimals'?ERC20.encodeFunctionResult(fn,[18]):encodeBytes32String(fn==='name'?'Maker':'MKR');}
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:b.id,result})};};
 const rpc=createEvmRpc({networkId:'polygon-mainnet',url:'https://rpc.example',expectedGenesisHash:genesis,fetchImpl});
 const result=await rpc.inspectToken(contract);assert.equal(result.symbol,'MKR');assert.equal(result.name,'Maker');assert.equal(result.chainId,'137');
});

test('Polygon catalog and USD grants install atomically in its isolated database without granting API policy writes',async()=>{
 const pg=new PGlite();
 try{
  await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
  for(const kind of ['api','worker','reviewer'])await pg.exec('CREATE ROLE evm_polygon_mainnet_'+kind);
  await pg.exec(await readFile(new URL('../sql/002_network_usd_policy.sql',import.meta.url),'utf8'));
  await pg.exec(await readFile(new URL('../sql/002_network_usd_polygon_grants.sql',import.meta.url),'utf8'));
  const permissions=(await pg.query("SELECT has_table_privilege('evm_polygon_mainnet_api','evm_network_policies','UPDATE') AS api_write,has_table_privilege('evm_polygon_mainnet_reviewer','evm_network_policies','UPDATE') AS reviewer_write,has_table_privilege('evm_polygon_mainnet_worker','evm_usd_reservations','UPDATE') AS mutable_evidence")).rows[0];
  assert.deepEqual(permissions,{api_write:false,reviewer_write:true,mutable_evidence:false});
  await pg.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',['polygon-mainnet','137','0x'+'a'.repeat(64)]);
  const query=(sql,params)=>sql.includes('pg_advisory_xact_lock')?Promise.resolve({rows:[]}):sql==='SELECT current_user AS role'?Promise.resolve({rows:[{role:'evm_polygon_mainnet_reviewer'}]}):pg.query(sql,params);
  const db={query,connect:async()=>({query,release(){}})};
  const verified=POLYGON_TOKENS.map(r=>({...r,id:assetId('polygon-mainnet',r.contract),codeHash:'0x'+'a'.repeat(64)}));
  await configurePolygonTokens(db,verified,'test');assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_assets')).rows[0].n,20);
  await pg.query('UPDATE evm_assets SET enabled=false WHERE id=$1',[verified[0].id]);
  await configurePolygonTokens(db,verified,'replay');assert.equal((await pg.query('SELECT enabled FROM evm_assets WHERE id=$1',[verified[0].id])).rows[0].enabled,false);
  // A changed identity late in the catalog must roll back earlier insertions and audit.
  await pg.query('DELETE FROM evm_assets WHERE id=$1',[verified[0].id]);
  await assert.rejects(configurePolygonTokens(db,verified.map((r,i)=>i===19?{...r,codeHash:'0x'+'b'.repeat(64)}:r),'conflict'),{code:'TOKEN_IDENTITY_CHANGED'});
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_assets')).rows[0].n,19);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_audit')).rows[0].n,2);
 }finally{await pg.close();}
});
