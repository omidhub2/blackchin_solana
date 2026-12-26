import test from 'node:test';
import assert from 'node:assert/strict';
import {walletIdentity} from '../wallet.mjs';
import {createExecution} from '../execution.mjs';
import {Cell} from '@ton/core';
test('TON fee estimation constructs deployment data without a private key, checks ownership and reserves native gas',async()=>{
  const own=walletIdentity(Buffer.alloc(32,7),0),other=walletIdentity(Buffer.alloc(32,7),1),account={address:own.address,public_key:own.publicKey};let balance='2000000000';
  const rpc={accountInfo:async()=>({state:'uninitialized',balance}),balance:async()=>({state:'uninitialized',amountAtomic:'0'}),seqno:async()=>0,estimateFee:async(_owner,draft)=>{assert.ok(draft.initCode);assert.ok(draft.initData);const body=Cell.fromBase64(draft.body).beginParse();assert.equal(body.loadUint(32),0x7369676e);return '10000';}};
  const execution=createExecution({db:{},rpc,policy:{},now:()=>1800000000000}),input={account,asset:{kind:'native',id:'ton-mainnet:native'},to:other.address,amountAtomic:'1000000000'};
  const estimate=await execution.prepare(input);assert.equal(estimate.maxFeeAtomic,'30000');assert.equal(estimate.seqno,0);assert.equal(estimate.sourceState,'uninitialized');
  await assert.rejects(execution.prepare({...input,account:{...account,address:other.address}}),{code:'TON_ACCOUNT_KEY_MISMATCH'});
  balance='1000000001';await assert.rejects(execution.prepare(input),{code:'INSUFFICIENT_BALANCE_FOR_AMOUNT_AND_FEE'});
});
