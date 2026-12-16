import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvmRpc } from '../rpc.mjs';
import { BSC_TOKENS, verifyBscTokens, configureBscTokens } from '../bsc-token-catalog.mjs';
import { assetId } from '../domain.mjs';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

test('log-only provider is anchored to primary block and cannot receive broadcast or signing requests',async()=>{
  const calls=[],hash='0x'+'a'.repeat(64);
  let chain='0x38',secondaryHash=hash;
  const fetchImpl=async(url,options)=>{
    const body=JSON.parse(options.body),secondary=String(url).includes('logs.example');calls.push([secondary,body.method]);
    let result=body.method==='eth_chainId'?chain:body.method==='eth_getBlockByNumber'?{hash:secondary?secondaryHash:hash,number:'0x10'}:[];
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:body.id,result})};
  };
  const rpc=createEvmRpc({networkId:'bsc-mainnet',url:'https://primary.example',tokenLogsUrl:'https://logs.example',expectedGenesisHash:hash,fetchImpl});
  const filter={fromBlock:'0x10',toBlock:'0x10',address:[BSC_TOKENS[0].contract]};
  assert.deepEqual(await rpc.call('eth_getLogs',[filter]),[]);
  await rpc.call('eth_sendRawTransaction',['0x00']);
  assert.deepEqual(calls.at(-1),[false,'eth_sendRawTransaction']);
  secondaryHash='0x'+'b'.repeat(64);
  await assert.rejects(rpc.call('eth_getLogs',[filter]),{code:'TOKEN_LOG_NETWORK_MISMATCH'});
  secondaryHash=hash;chain='0x1';
  await assert.rejects(rpc.call('eth_getLogs',[filter]),{code:'TOKEN_LOG_NETWORK_MISMATCH'});
  await assert.rejects(rpc.call('eth_getLogs',[{fromBlock:'0x10',toBlock:'latest'}]),{code:'EXACT_TOKEN_LOG_BLOCK_REQUIRED'});
});

test('catalog rejects a wrong network or unusable log API before database writes',async()=>{
  await assert.rejects(verifyBscTokens({networkId:'ethereum-mainnet'}),{code:'BSC_MAINNET_REQUIRED'});
  const rpc={networkId:'bsc-mainnet',verifyNetworkIdentity:async()=>true,verifyToken:async(contract,decimals)=>({contract,decimals,codeHash:'0x'+'a'.repeat(64)}),finalizedHeight:async()=>16n,call:async()=>null};
  await assert.rejects(verifyBscTokens(rpc),{code:'TOKEN_LOG_SUPPORT_REQUIRED'});
  rpc.call=async()=>[];
  const tokens=await verifyBscTokens(rpc);
  assert.equal(tokens.length,20);assert.equal(new Set(tokens.map(t=>t.id)).size,20);
  assert.equal(tokens.find(t=>t.symbol==='DOGE').decimals,8);
  assert.equal(tokens.find(t=>t.symbol==='BabyDoge').decimals,9);
});

test('catalog registration rolls back all six assets on identity conflict and preserves native BNB',async()=>{
  const verified=BSC_TOKENS.map(row=>({...row,id:assetId('bsc-mainnet',row.contract),codeHash:'0x'+'a'.repeat(64)}));
  const queries=[];
  const client={release(){},async query(sql,params){queries.push([sql,params]);
    if(sql.includes('current_user'))return {rows:[{role:'evm_bsc_mainnet_reviewer'}]};
    if(sql.includes('FROM evm_instance'))return {rows:[{network_id:'bsc-mainnet',chain_id:'56'}]};
    if(sql.includes('FROM evm_assets')&&params[1]===verified[2].id)return {rows:[{kind:'erc20',contract_address:verified[2].contract,decimals:6,code_hash:verified[2].codeHash}]};
    return {rows:[]};}};
  await assert.rejects(configureBscTokens({connect:async()=>client},verified,'deployment'),{code:'TOKEN_IDENTITY_CHANGED'});
  assert.equal(queries.at(-1)[0],'ROLLBACK');
  assert.ok(!queries.some(([sql,params])=>sql.includes('evm_assets')&&params?.includes('bsc-mainnet:native')));
  assert.ok(!queries.some(([sql])=>sql==='COMMIT'));
});

test('real PostgreSQL catalog enable/restore is atomic, audited and preserves BNB and policy',async()=>{
  const pg=new PGlite();
  try{
    await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
    await pg.query("INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES('bsc-mainnet','56',$1)",['0x'+'a'.repeat(64)]);
    await pg.exec("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES('bsc-mainnet','bsc-mainnet:native','native','BNB',18,true)");
    const query=async(sql,params)=>sql.includes('pg_advisory_xact_lock')?{rows:[]}:sql.includes('current_user AS role')?{rows:[{role:'evm_bsc_mainnet_reviewer'}]}:pg.query(sql,params);
    const db={connect:async()=>({query,release(){}})};
    const verified=BSC_TOKENS.map(row=>({...row,id:assetId('bsc-mainnet',row.contract),codeHash:'0x'+'a'.repeat(64)}));
    const snapshot=await configureBscTokens(db,verified,'test');
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_assets WHERE enabled=true')).rows[0].n,21);
    await configureBscTokens(db,verified,'test',snapshot);
    assert.deepEqual((await pg.query('SELECT symbol FROM evm_assets WHERE enabled=true')).rows,[{symbol:'BNB'}]);
    await pg.query('UPDATE evm_assets SET code_hash=$1 WHERE id=$2',['0x'+'b'.repeat(64),verified[2].id]);
    await assert.rejects(configureBscTokens(db,verified,'test'),{code:'TOKEN_IDENTITY_CHANGED'});
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM evm_assets WHERE kind='erc20' AND enabled=true")).rows[0].n,0);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_audit')).rows[0].n,2);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM evm_policies')).rows[0].n,0);
  }finally{await pg.close();}
});
