import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadRpcPolicy} from '../rpc-read-policy.mjs';
import {createEvmRpc} from '../rpc.mjs';

test('read retries honor bounded provider cooldown; sends are never automatically retried',async()=>{
 let clock=1000,calls=0;const waits=[],policy=createReadRpcPolicy({intervalMs:100,retries:2,now:()=>clock,sleep:async ms=>{waits.push(ms);clock+=ms;}});
 const result=await policy('eth_getLogs',async()=>{if(++calls<3)throw Object.assign(Error(),{code:'EVM_RPC_RATE_LIMITED',retryAfterMs:1000});return 'ok';});
 assert.equal(result,'ok');assert.equal(calls,3);assert.deepEqual(waits,[1000,1000]);
 calls=0;await assert.rejects(policy('eth_sendRawTransaction',async()=>{calls++;throw Object.assign(Error(),{code:'EVM_RPC_RATE_LIMITED',retryAfterMs:1000});}));assert.equal(calls,1);
});
test('permanent RPC failures and long Retry-After do not trigger immediate repeated requests',async()=>{
 let calls=0;const policy=createReadRpcPolicy({retries:2,now:()=>1000,sleep:async()=>{throw Error('must not sleep');}});
 await assert.rejects(policy('eth_getLogs',async()=>{calls++;throw Object.assign(Error(),{code:'EVM_RPC_REJECTED'});}));assert.equal(calls,1);
 await assert.rejects(policy('eth_getLogs',async()=>{calls++;throw Object.assign(Error(),{code:'EVM_RPC_RATE_LIMITED',retryAfterMs:60000});}));assert.equal(calls,2);
 await assert.rejects(policy('eth_getLogs',async()=>{calls++;}));assert.equal(calls,2);
});
test('range logs pin both canonical anchors, chunk contracts and keep batching opt-in',async()=>{
 const hash=n=>'0x'+n.toString(16).padStart(64,'0'),calls=[],contracts=Array.from({length:20},(_,i)=>'0x'+(i+1).toString(16).padStart(40,'0'));
 let wrong=false;const fetchImpl=async(_url,options)=>{const q=JSON.parse(options.body);calls.push(q);const result=q.method==='eth_chainId'?'0x38':q.method==='eth_getBlockByNumber'?{number:q.params[0],hash:wrong?hash(999):hash(Number(BigInt(q.params[0])))}:[];return new Response(JSON.stringify({jsonrpc:'2.0',id:q.id,result}));};
 const options={networkId:'bsc-mainnet',url:'https://example.invalid',expectedGenesisHash:hash(0),fetchImpl};
 assert.equal(createEvmRpc(options).scanTransferLogsRange,undefined);
 const rpc=createEvmRpc({...options,scannerLogRangeEnabled:true});
 const input={first:{number:'0x1',hash:hash(1)},last:{number:'0x19',hash:hash(25)},contracts,toTopics:[hash(1)]};
 assert.deepEqual(await rpc.scanTransferLogsRange(input),[]);assert.equal(calls.length,7);assert.equal(calls.filter(q=>q.method==='eth_getLogs').length,4);
 assert.ok(calls.filter(q=>q.method==='eth_getLogs').every(q=>q.params[0].fromBlock==='0x1'&&q.params[0].toBlock==='0x19'&&q.params[0].address.length===5));
 wrong=true;calls.length=0;await assert.rejects(rpc.scanTransferLogsRange(input),{code:'TOKEN_LOG_NETWORK_MISMATCH'});assert.equal(calls.filter(q=>q.method==='eth_getLogs').length,0);
 await assert.rejects(rpc.scanTransferLogsRange({...input,last:{number:'0x1a',hash:hash(26)}}),{code:'INVALID_TOKEN_LOG_WINDOW'});
});
test('HTTP 429 with a non-JSON body remains identifiable without exposing the endpoint token',async()=>{
 const rpc=createEvmRpc({networkId:'bsc-mainnet',url:'https://example.invalid/fixture-secret',expectedGenesisHash:'0x'+'a'.repeat(64),fetchImpl:async()=>new Response('private body',{status:429,headers:{'Retry-After':'30'}})});
 await assert.rejects(rpc.head(),error=>error.code==='EVM_RPC_RATE_LIMITED'&&error.retryAfterMs===30000&&!String(error).includes('fixture-secret'));
});
