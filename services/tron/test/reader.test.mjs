import test from 'node:test';
import assert from 'node:assert/strict';
import {address,assetId,derivationPath,sun} from '../domain.mjs';
import {createTronReader} from '../rpc.mjs';
const owner='TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',genesis='0'.repeat(64),hash='a'.repeat(64);
test('TRON identities use Base58Check, 195 derivation and exact SUN instead of EVM addresses',()=>{
 assert.equal(address(owner),owner);assert.throws(()=>address('0x'+'a'.repeat(40)));assert.throws(()=>address(owner.slice(0,-1)+'8'));
 assert.equal(derivationPath(2),"m/44'/195'/0'/0/2");assert.throws(()=>derivationPath(-1));assert.equal(assetId(owner),'tron-mainnet:trc20:'+owner);assert.throws(()=>sun(9007199254740992));
});
test('TRON reader pins genesis, scopes assets and does not treat unknown transactions as failed',async()=>{
 const seen=[];let mismatch=false;
 const reader=createTronReader({minIntervalMs:0,url:'https://tron.example/',genesisBlockId:genesis,fetchImpl:async(url,request)=>{
  seen.push(url.pathname);let row={};
  if(url.pathname==='/wallet/getblockbynum')row={blockID:mismatch?'b'.repeat(64):genesis};
  if(url.pathname.endsWith('/getaccount'))row={address:owner,balance:1234567};
  return {ok:true,json:async()=>row};
 }});
 assert.deepEqual(await reader.balance(owner),{amountAtomic:'1234567',activated:true});
 await assert.rejects(reader.balance(owner,{id:'bsc-mainnet:native',kind:'native'}),{code:'TRON_ASSET_NETWORK_MISMATCH'});
 assert.deepEqual(await reader.transactionStatus(hash),{status:'unknown',txId:hash});assert.ok(seen.every(p=>!p.includes('broadcast')));
 mismatch=true;await assert.rejects(reader.verifyNetworkIdentity(),{code:'TRON_NETWORK_IDENTITY_MISMATCH'});
});
test('solidified failed receipts retain transaction fees and are never reported as completed',async()=>{
 const reader=createTronReader({minIntervalMs:0,url:'https://tron.example/',genesisBlockId:genesis,fetchImpl:async url=>({ok:true,json:async()=>url.pathname==='/wallet/getblockbynum'?{blockID:genesis}:url.pathname.endsWith('gettransactionbyid')?{txID:hash,ret:[{contractRet:'OUT_OF_ENERGY'}]}:{id:hash,blockNumber:100,fee:1000000,receipt:{result:'OUT_OF_ENERGY'}}})});
 assert.deepEqual(await reader.transactionStatus(hash),{status:'failed',txId:hash,blockNumber:'100',feeSun:'1000000',solidified:true});
});
