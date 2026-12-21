import test from 'node:test';
import assert from 'node:assert/strict';
import {safeRpcResult} from '../scripts/publicnode-rpc-diagnostics.mjs';

test('RPC diagnostics retain HTTP/rate metadata and omit remote messages, URLs and token-shaped fields',()=>{
 const response=new Response('{}',{status:429,headers:{'Retry-After':'5','x-secret':'fixture-token'}});
 const result=safeRpcResult('eth_getLogs',response,{id:1,error:{code:-32005,message:'fixture-token https://private.example/key'},token:'fixture-token'},1);
 assert.deepEqual(result,{method:'eth_getLogs',httpStatus:429,rpcErrorCode:-32005,responseIdMatches:true,retryAfterSeconds:5});
 assert.ok(!JSON.stringify(result).includes('fixture-token'));
});
test('malformed retry headers and unrecognized method strings cannot leak into diagnostic output',()=>{
 const result=safeRpcResult('fixture-token',new Response('{}',{status:403,headers:{'Retry-After':'fixture-token'}}),{id:'different',error:{code:'fixture-token'}},1);
 assert.deepEqual(result,{method:'other',httpStatus:403,responseIdMatches:false});
});
