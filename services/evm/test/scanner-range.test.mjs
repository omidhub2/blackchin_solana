import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {ERC20} from '../domain.mjs';
import {createEvmScanner} from '../scanner.mjs';

const networkId='bsc-mainnet',hash=n=>'0x'+n.toString(16).padStart(64,'0'),wallet='0x'+'1'.repeat(40),sender='0x'+'2'.repeat(40),contract='0x'+'3'.repeat(40);
async function fixture(t,range){
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec(await readFile(new URL('../sql/business.sql',import.meta.url),'utf8'));
 const root=randomUUID(),account=randomUUID();
 await pg.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[networkId,'56',hash(0)]);
 await pg.query("INSERT INTO evm_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Test','active')",[networkId,root]);
 await pg.query("INSERT INTO evm_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,0,$4)",[networkId,account,root,wallet]);
 await pg.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','BNB',18,true)",[networkId,networkId+':native']);
 await pg.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20','USDT',6,$3,$4,true)",[networkId,networkId+':erc20:'+contract,contract,hash(70)]);
 await pg.query("INSERT INTO evm_scanner_cursor(network_id,height,block_hash) VALUES($1,0,$2)",[networkId,hash(0)]);
 const query=(sql,args)=>/SELECT pg_try_advisory_lock/.test(sql)?Promise.resolve({rows:[{locked:true}]}):/SELECT pg_advisory_unlock/.test(sql)?Promise.resolve({rows:[]}):pg.query(sql,args);
 const db={query,connect:async()=>({query,release(){}})},calls=[];let malicious=null;
 const event=ERC20.encodeEventLog(ERC20.getEvent('Transfer'),[sender,wallet,7n]);
 const log={...event,address:contract,transactionHash:hash(900),blockHash:hash(2),blockNumber:'0x2',logIndex:'0x0',removed:false};
 const rpc={verifyNetworkIdentity:async()=>true,finalizedHeight:async()=>25n,
  call:async(method,params)=>{calls.push({method,params});if(method==='eth_getBlockByNumber'){const n=Number(BigInt(params[0]));return {number:params[0],hash:hash(n),parentHash:malicious==='parent'&&n===3?hash(999):hash(n-1),transactions:n===2?[{to:wallet,from:sender,value:'0x9',hash:hash(901)}]:[]};}if(method==='eth_getLogs')return BigInt(params[0].fromBlock)===2n?[log]:[];throw Error('Unexpected RPC');},
  receipt:async tx=>({transactionHash:tx,blockHash:malicious==='receipt'?hash(999):hash(2),status:'0x1',logs:tx===hash(900)?[log]:[]})};
 if(range)rpc.scanTransferLogsRange=async input=>{calls.push({method:'range',input});return BigInt(input.first.number)<=2n&&BigInt(input.last.number)>=2n?[{...log,...(malicious==='log'?{blockHash:hash(999)}:{})}]:[];};
 return {pg,db,rpc,calls,setFault:value=>{malicious=value;},scanner:createEvmScanner({db,networkId,rpc,startHeight:'1',nativeTraceMode:'direct-only'})};
}

test('range and legacy scanners credit the same native/token deposits and replay without duplicate events',async t=>{
 const old=await fixture(t,false),fast=await fixture(t,true);
 for(const f of [old,fast]){
  await f.scanner.run(25);const rows=(await f.pg.query('SELECT asset_id,amount_atomic,block_number,event_index FROM evm_chain_events ORDER BY asset_id')).rows;
  assert.equal(rows.length,2);f.rows=rows;
  assert.equal((await f.pg.query('SELECT height FROM evm_scanner_cursor')).rows[0].height,25);
  await f.pg.query('UPDATE evm_scanner_cursor SET height=0,block_hash=$1',[hash(0)]);await f.scanner.run(25);
  assert.equal((await f.pg.query('SELECT count(*)::int AS n FROM evm_chain_events')).rows[0].n,2);
  assert.equal((await f.pg.query("SELECT count(*)::int AS n FROM evm_outbox WHERE event_type='deposit.confirmed'")).rows[0].n,2);
 }
 assert.deepEqual(fast.rows,old.rows);
 assert.equal(old.calls.filter(r=>r.method==='eth_getLogs').length,50);
 assert.equal(fast.calls.filter(r=>r.method==='range').length,2);
});
test('a noncanonical token log or broken block parent never advances the saved history window',async t=>{
 const f=await fixture(t,true);f.setFault('log');await assert.rejects(f.scanner.run(25),{code:'TOKEN_REORG_EVIDENCE'});
 assert.equal((await f.pg.query('SELECT height FROM evm_scanner_cursor')).rows[0].height,0);
 assert.equal((await f.pg.query('SELECT count(*)::int AS n FROM evm_chain_events')).rows[0].n,0);
 f.setFault('parent');await assert.rejects(f.scanner.run(25),{code:'FINALIZED_REORG_DETECTED'});
 assert.equal((await f.pg.query('SELECT status FROM evm_scanner_cursor')).rows[0].status,'quarantined');
});
test('receipt mismatch cannot credit a block or skip its position in history',async t=>{
 const f=await fixture(t,true);f.setFault('receipt');await assert.rejects(f.scanner.run(25),{code:'SCANNER_RECEIPT_MISMATCH'});
 assert.equal((await f.pg.query('SELECT height FROM evm_scanner_cursor')).rows[0].height,1);
 assert.equal((await f.pg.query('SELECT count(*)::int AS n FROM evm_chain_events')).rows[0].n,0);
 f.setFault(null);await f.scanner.run(25);assert.equal((await f.pg.query('SELECT height FROM evm_scanner_cursor')).rows[0].height,25);
 assert.equal((await f.pg.query('SELECT count(*)::int AS n FROM evm_chain_events')).rows[0].n,2);
});
test('a 100-block catch-up job retains four contiguous 25-block windows and one credit per transfer',async t=>{
 const f=await fixture(t,true);f.rpc.finalizedHeight=async()=>100n;await f.scanner.run(100);
 const windows=f.calls.filter(row=>row.method==='range').map(row=>[Number(BigInt(row.input.first.number)),Number(BigInt(row.input.last.number))]);
 assert.deepEqual(windows,[[1,25],[26,50],[51,75],[76,100]]);
 assert.equal((await f.pg.query('SELECT height FROM evm_scanner_cursor')).rows[0].height,100);
 assert.equal((await f.pg.query('SELECT count(*)::int AS n FROM evm_chain_events')).rows[0].n,2);
});
