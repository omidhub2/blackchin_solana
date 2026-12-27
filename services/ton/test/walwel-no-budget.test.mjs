import test from 'node:test';
import assert from 'node:assert/strict';
import {walletIdentity} from '../wallet.mjs';
import {createExecution} from '../execution.mjs';
import {createWalwelTransferProof} from '../../../src/infrastructure/security/walwel-transfer-proof.js';
import {randomUUID} from 'node:crypto';

test('private TON preflight preserves execution checks while customer MFA replaces USD budgets',async()=>{
  const now=1800000000000,own=walletIdentity(Buffer.alloc(32,7),0),other=walletIdentity(Buffer.alloc(32,7),1);
  const rootId=randomUUID(),accountId=randomUUID(),actionId=randomUUID();
  const asset={id:'ton-mainnet:native',kind:'native',decimals:9,master_address:null,code_hash:null};
  const account={address:own.address,public_key:own.publicKey,status:'active',root_status:'active',root_id:rootId,account_index:0};
  const context={networkId:'ton-mainnet',chainId:'-239',tenantId:'2',id:randomUUID(),operation:'sign',
    rootId,accountId,accountIndex:0,idempotencyKey:'walwel:'+actionId,asset,from:own.address,to:other.address,
    amountAtomic:'1000000',maxFeeAtomic:'30000',seqno:0,sourceState:'uninitialized',recipientState:'uninitialized',
    comment:'',validUntil:Math.floor(now/1000)+600,walwelUserPolicy:true,
    requester:{kind:'tenant',purpose:'walwel',tenantId:'2'}};
  const codec=createWalwelTransferProof({key:Buffer.alloc(32,3),tenantId:'2',now:()=>now});
  context.requester.walwelProof=codec.issue({networkId:context.networkId,userId:randomUUID(),actionId,rootId,accountId,accountIndex:0,
    idempotencyKey:context.idempotencyKey,from:context.from,to:context.to,amountAtomic:context.amountAtomic,
    assetId:asset.id,feeLimitAtomic:context.maxFeeAtomic,mfaStep:1,authVersion:'1'});
  let budgets=0;
  const policy={authorize:async()=>{budgets++;return false;}};
  const db={async query(sql){
    if(sql.includes('FROM ton_accounts'))return {rows:[account]};
    if(sql.includes('FROM ton_assets'))return {rows:[asset]};
    if(sql.includes('FROM ton_withdrawals'))return {rows:[{}]};
    throw Error('Unexpected query');
  }};
  let balance='2000000';
  const rpc={accountInfo:async()=>({state:'uninitialized',balance}),balance:async()=>({state:'uninitialized'}),
    seqno:async()=>0,estimateFee:async()=> '10000'};
  const execution=createExecution({db,rpc,policy,quotePrice:async()=>{throw Error('USD price requested');},now:()=>now});
  assert.equal(await execution.preflight(context),true);assert.equal(budgets,0);
  assert.equal(await execution.preflight({...context,walwelUserPolicy:undefined}),false);assert.equal(budgets,1);
  balance='0';
  await assert.rejects(execution.preflight(context),{code:'INSUFFICIENT_BALANCE_FOR_AMOUNT_AND_FEE'});
});
