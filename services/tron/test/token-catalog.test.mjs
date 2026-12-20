import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {TRON_TOKENS,verifyTronTokens,configureTronTokens} from '../token-catalog.mjs';
import {assetId,address} from '../domain.mjs';
const codeHash='0x'+'a'.repeat(64),networkId='tron-mainnet';
const verified=TRON_TOKENS.map(row=>({...row,id:assetId(networkId,row.contract),codeHash}));
const rpc={networkId,verifyNetworkIdentity:async()=>true,probeTokenLogs:async()=>true,inspectToken:async contract=>({...TRON_TOKENS.find(row=>row.contract===contract),symbol:TRON_TOKENS.find(row=>row.contract===contract).onChainSymbol??TRON_TOKENS.find(row=>row.contract===contract).symbol,networkId,codeHash})};
async function database(){
 const pg=new PGlite();await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
 await pg.query('INSERT INTO tron_instance(network_id,chain_id,genesis_hash) VALUES($1,$1,$2)',[networkId,'a'.repeat(64)]);
 await pg.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','TRX',6,true)",[networkId,assetId(networkId)]);
 const query=(sql,params)=>sql.includes('pg_advisory_xact_lock')?Promise.resolve({rows:[]}):sql==='SELECT current_user AS role'?Promise.resolve({rows:[{role:'tron_mainnet_reviewer'}]}):pg.query(sql,params);
 return {query,connect:async()=>({query,release(){}}),close:()=>pg.close()};
}
test('twenty distinct Mainnet TRC20 identities require exact Base58, metadata and canonical log support',async()=>{
 assert.equal(TRON_TOKENS.length,20);assert.equal(new Set(TRON_TOKENS.map(row=>address(row.contract))).size,20);
 assert(!TRON_TOKENS.some(row=>['USDC','USDJ','USDDOLD','stUSDT'].includes(row.symbol)));
 assert.deepEqual(await verifyTronTokens(rpc),verified);
 await assert.rejects(verifyTronTokens({...rpc,networkId:'bsc-mainnet'}),{code:'TRON_NETWORK_REQUIRED'});
 await assert.rejects(verifyTronTokens({...rpc,probeTokenLogs:async()=>{throw Error('unsupported');}}));
 await assert.rejects(verifyTronTokens({...rpc,inspectToken:async contract=>({...await rpc.inspectToken(contract),decimals:5})}),{code:'TRC20_CATALOG_IDENTITY_MISMATCH'});
 await assert.rejects(verifyTronTokens({...rpc,inspectToken:async contract=>({...await rpc.inspectToken(contract),contract:contract.toLowerCase()})}),{code:'TRC20_CATALOG_IDENTITY_MISMATCH'});
});
test('catalog registration preserves TRX, existing disable decisions and rollback evidence',async()=>{
 const db=await database();try{
  const first=verified[0];await db.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20',$3,$4,$5,$6,false)",[networkId,first.id,first.symbol,first.decimals,first.contract,first.codeHash]);
  const snapshot=await configureTronTokens(db,verified,'test:catalog');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_assets')).rows[0].n,21);
  assert.equal((await db.query('SELECT enabled FROM tron_assets WHERE id=$1',[first.id])).rows[0].enabled,false);
  assert.equal((await db.query('SELECT enabled FROM tron_assets WHERE id=$1',[assetId(networkId)])).rows[0].enabled,true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_assets WHERE enabled=true')).rows[0].n,20);
  await configureTronTokens(db,verified,'test:restore',{restore:snapshot});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_assets WHERE enabled=true')).rows[0].n,1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_audit')).rows[0].n,2);
 }finally{await db.close();}
});
test('identity conflict rolls back every catalog write while keeping native TRX',async()=>{
 const db=await database();try{
  const bad=verified[4];await db.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20',$3,$4,$5,$6,false)",[networkId,bad.id,bad.symbol,bad.decimals,bad.contract,'0x'+'b'.repeat(64)]);
  await assert.rejects(configureTronTokens(db,verified,'test:catalog'),{code:'TOKEN_IDENTITY_CHANGED'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_assets')).rows[0].n,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM tron_audit')).rows[0].n,0);
 }finally{await db.close();}
});
