import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeBytes32String} from 'ethers';
import {ERC20,assetId} from '../domain.mjs';
import {createUsdPrices} from '../usd-prices.mjs';
import {createNetworkPolicy,valueUsd} from '../network-policy.mjs';
import {createEvmRpc} from '../rpc.mjs';
import {ETHEREUM_TOKENS,verifyEthereumTokens,configureEthereumTokens} from '../ethereum-token-catalog.mjs';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('Ethereum USD pricing uses Ethereum WETH/contract addresses and refuses BSC assets',async()=>{
 const now=1800000000000,seen=[];
 const pricing=createUsdPrices({networkId:'ethereum-mainnet',now:()=>now,fetchImpl:async url=>{seen.push(String(url));assert.match(url.pathname,/token_price\/ethereum$/);const contract=url.searchParams.get('contract_addresses');return {ok:true,json:async()=>({[contract]:{usd:contract==='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'?2000:1,last_updated_at:now/1000}})};}});
 const eth=await pricing({id:'ethereum-mainnet:native',kind:'native'});assert.equal(eth.contract,'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2');
 const usdc=ETHEREUM_TOKENS.find(t=>t.symbol==='USDC');assert.equal(usdc.decimals,6);
 const quote=await pricing({id:assetId('ethereum-mainnet',usdc.contract),kind:'erc20',contract_address:usdc.contract});assert.equal(quote.networkId,'ethereum-mainnet');
 assert.equal(valueUsd('1000000',6,{priceE8:'100000000'}),'1000000');
 await assert.rejects(pricing({id:'bsc-mainnet:native',kind:'native'}),{code:'USD_PRICE_NETWORK_MISMATCH'});
 assert.equal(createNetworkPolicy({db:{},networkId:'ethereum-mainnet'}).mode,'network-usd');assert.equal(seen.length,2);
});
test('Ethereum catalog verifies its own chain, all decimals and disjoint five-contract log batches',async()=>{
 await assert.rejects(verifyEthereumTokens({networkId:'bsc-mainnet'}),{code:'ETHEREUM_MAINNET_REQUIRED'});
 const filters=[];
 const rpc={networkId:'ethereum-mainnet',verifyNetworkIdentity:async()=>true,verifyToken:async(contract,decimals)=>({contract,decimals,codeHash:'0x'+'a'.repeat(64)}),finalizedHeight:async()=>100n,call:async(method,params)=>{assert.equal(method,'eth_getLogs');filters.push(params[0]);return [];}};
 const verified=await verifyEthereumTokens(rpc);assert.equal(verified.length,20);assert.equal(filters.length,4);assert.equal(new Set(filters.flatMap(f=>f.address)).size,20);
 const usdt=verified.find(t=>t.symbol==='USDT');assert.equal(usdt.decimals,6);assert.equal(usdt.contract,'0xdac17f958d2ee523a2206206994597c13d831ec7');
 let writes=0;await assert.rejects(configureEthereumTokens({connect:async()=>{writes++;throw Error('must not write');}},verified.map((t,i)=>i===0?{...t,contract:'0x55d398326f99059ff775485246999027b3197955'}:t),'test'),{code:'INVALID_TOKEN_CATALOG'});assert.equal(writes,0);
});
test('legacy bytes32 ERC20 name/symbol metadata is supported without relaxing chain identity',async()=>{
 const genesis='0x'+'a'.repeat(64),contract=ETHEREUM_TOKENS.find(t=>t.symbol==='MKR').contract;
 const fetchImpl=async(_url,options)=>{const b=JSON.parse(options.body);let result;
  if(b.method==='eth_chainId')result='0x1';if(b.method==='eth_getBlockByNumber')result={hash:genesis};if(b.method==='eth_getCode')result='0x60006000';
  if(b.method==='eth_call'){const fn=['name','symbol','decimals'].find(name=>ERC20.encodeFunctionData(name)===b.params[0].data);result=fn==='decimals'?ERC20.encodeFunctionResult(fn,[18]):encodeBytes32String(fn==='name'?'Maker':'MKR');}
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:b.id,result})};};
 const rpc=createEvmRpc({networkId:'ethereum-mainnet',url:'https://rpc.example',expectedGenesisHash:genesis,fetchImpl});
 const result=await rpc.inspectToken(contract);assert.equal(result.symbol,'MKR');assert.equal(result.name,'Maker');assert.equal(result.chainId,'1');
});

test('Ethereum catalog and USD grants install atomically in its isolated database without granting API policy writes',async()=>{
 const pg=new PGlite();
 try{
  await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
  for(const kind of ['api','worker','reviewer'])await pg.exec('CREATE ROLE evm_ethereum_mainnet_'+kind);
  await pg.exec(await readFile(new URL('../sql/002_network_usd_policy.sql',import.meta.url),'utf8'));
  await pg.exec(await readFile(new URL('../sql/002_network_usd_ethereum_grants.sql',import.meta.url),'utf8'));
  const permissions=(await pg.query("SELECT has_table_privilege('evm_ethereum_mainnet_api','evm_network_policies','UPDATE') AS api_write,has_table_privilege('evm_ethereum_mainnet_reviewer','evm_network_policies','UPDATE') AS reviewer_write,has_table_privilege('evm_ethereum_mainnet_worker','evm_usd_reservations','UPDATE') AS mutable_evidence")).rows[0];
  assert.deepEqual(permissions,{api_write:false,reviewer_write:true,mutable_evidence:false});
  await pg.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',['ethereum-mainnet','1','0x'+'a'.repeat(64)]);
  const query=(sql,params)=>sql.includes('pg_advisory_xact_lock')?Promise.resolve({rows:[]}):sql==='SELECT current_user AS role'?Promise.resolve({rows:[{role:'evm_ethereum_mainnet_reviewer'}]}):pg.query(sql,params);
  const db={query,connect:async()=>({query,release(){}})};
  const verified=ETHEREUM_TOKENS.map(r=>({...r,id:assetId('ethereum-mainnet',r.contract),codeHash:'0x'+'a'.repeat(64)}));
  await configureEthereumTokens(db,verified,'test');assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_assets')).rows[0].n,20);
  await pg.query('UPDATE evm_assets SET enabled=false WHERE id=$1',[verified[0].id]);
  await configureEthereumTokens(db,verified,'replay');assert.equal((await pg.query('SELECT enabled FROM evm_assets WHERE id=$1',[verified[0].id])).rows[0].enabled,false);
  // A changed identity late in the catalog must roll back earlier insertions and audit.
  await pg.query('DELETE FROM evm_assets WHERE id=$1',[verified[0].id]);
  await assert.rejects(configureEthereumTokens(db,verified.map((r,i)=>i===19?{...r,codeHash:'0x'+'b'.repeat(64)}:r),'conflict'),{code:'TOKEN_IDENTITY_CHANGED'});
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_assets')).rows[0].n,19);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_audit')).rows[0].n,2);
 }finally{await pg.close();}
});
