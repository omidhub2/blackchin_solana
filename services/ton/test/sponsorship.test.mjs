import test from 'node:test';
import assert from 'node:assert/strict';
import {Cell,loadMessage} from '@ton/core';
import {loadOutListExtendedV5R1} from '@ton/ton/dist/wallets/v5r1/WalletV5R1Actions.js';
import {signVerify} from '@ton/crypto';
import {walletIdentity,signIntent,normalizedExternalHash} from '../wallet.mjs';
import {createExecution} from '../execution.mjs';

const seed=Buffer.alloc(32,7),now=1800000000000;
const payer=walletIdentity(seed,0),child=walletIdentity(seed,1);
const master='0:'+'11'.repeat(32),jettonWallet='0:'+'22'.repeat(32);
const asset={id:'ton-mainnet:jetton:'+master,kind:'jetton',master_address:master,code_hash:'token',decimals:6};
function actions(body,identity,operation,seqno){
  const bits=body.bits.length-512;
  const signed=body.beginParse().loadBits(bits);
  const signingCell=Cell.fromBase64(body.toBoc().toString('base64'));
  const slice=signingCell.beginParse();
  slice.skip(bits);
  assert.ok(signVerify(new Cell({bits:signed,refs:body.refs}).hash(),slice.loadBuffer(64),Buffer.from(identity.publicKey,'hex')));
  const payload=body.beginParse();
  assert.equal(payload.loadUint(32),operation);
  payload.skip(32);payload.skip(32);
  assert.equal(payload.loadUint(32),seqno);
  return loadOutListExtendedV5R1(payload);
}
test('Child 0 signs the funded envelope and Child 1 independently signs the exact token sweep',()=>{
  const context={networkId:'ton-mainnet',chainId:'-239',operation:'sign',accountIndex:1,
    from:child.address,to:payer.address,asset,amountAtomic:'1000000',maxFeeAtomic:'200000000',
    seqno:2,validUntil:Math.floor(now/1000)+600,sourceState:'active',recipientState:'active',
    jettonWallet,jettonWalletVerified:true,attachedNativeAtomic:'100000000',queryId:'123',
    feeSponsor:{accountIndex:0,from:payer.address,publicKey:payer.publicKey,seqno:8,sourceState:'active',amountAtomic:'110000000'}};
  const result=signIntent(seed,context,now);
  assert.equal(result.normalizedMessageHash,normalizedExternalHash(result.signedBoc));
  const message=loadMessage(Cell.fromBase64(result.signedBoc).beginParse());
  assert.equal(message.info.dest.toRawString(),payer.address);
  const relay=actions(message.body,payer,0x7369676e,8)[0].outMsg;
  assert.equal(relay.info.dest.toRawString(),child.address);
  assert.equal(relay.info.value.coins,110000000n);
  const transfer=actions(relay.body,child,0x73696e74,2)[0].outMsg;
  assert.equal(transfer.info.dest.toRawString(),jettonWallet);
  const token=transfer.body.beginParse();
  assert.equal(token.loadUint(32),0x0f8a7ea5);assert.equal(token.loadUintBig(64),123n);
  assert.equal(token.loadCoins(),1000000n);assert.equal(token.loadAddress().toRawString(),payer.address);
  for(const changed of [{accountIndex:0},{to:child.address},{feeSponsor:{...context.feeSponsor,from:master}},{feeSponsor:{...context.feeSponsor,amountAtomic:'300000000'}}]){
    assert.throws(()=>signIntent(seed,{...context,...changed},now));
  }
});

test('fee sponsor is resolved from the same root and its balance and nonce are checked',async()=>{
  const account={...child,address:child.address,public_key:child.publicKey,tenant_id:'2',root_id:'root',account_index:1};
  let payerBalance='1000000000',exists=true,payerSeqno=8;
  const db={async query(_sql,args){
    assert.deepEqual(args,['ton-mainnet','2','root',payer.address]);
    return {rows:exists?[{id:'payer',address:payer.address,public_key:payer.publicKey}]:[]};
  }};
  const rpc={accountInfo:async owner=>({state:'uninitialized',balance:owner===payer.address?payerBalance:'0'}),
    balance:async()=>({state:'uninitialized'}),seqno:async owner=>owner===payer.address?payerSeqno:0,
    inspectToken:async()=>({codeHash:'token',decimals:6}),
    jettonWallet:async()=>({amountAtomic:'1000000',address:jettonWallet}),
    estimateFee:async()=> '10000'};
  payerSeqno=0;
  const execution=createExecution({db,rpc,policy:{},now:()=>now});
  const input={account,asset,to:payer.address,amountAtomic:'1000000'};
  const result=await execution.prepare(input);
  assert.equal(result.feeSponsor.from,payer.address);
  assert.ok(BigInt(result.maxFeeAtomic)>BigInt(result.feeSponsor.amountAtomic));
  await execution.prepare({...input,context:result});
  payerBalance='1';
  await assert.rejects(execution.prepare(input),{code:'TON_SPONSOR_INSUFFICIENT_BALANCE'});
  payerBalance='1000000000';exists=false;
  await assert.rejects(execution.prepare(input),{code:'TON_FEE_SPONSOR_NOT_FOUND'});
  exists=true;
  await assert.rejects(execution.prepare({...input,account:{...account,account_index:0}}),{code:'INSUFFICIENT_BALANCE_FOR_AMOUNT_AND_FEE'});
});
