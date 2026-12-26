import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,generateKeyPairSync} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createTonAuthority} from '../authority.mjs';
import {createWalwelTransferProof} from '../../../src/infrastructure/security/walwel-transfer-proof.js';
import {verifyCapability} from '../../tron/security.mjs';

test('TON corporate approval, fresh credential and private preflight all precede signing; Walwel approval binds the exact user action',async()=>{
  const pg=new PGlite(),db={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'),now=1800000000000;let live=true,preflight=false;
  try{
    await pg.exec(await readFile(new URL('../sql/authority.sql',import.meta.url),'utf8'));
    const saved=new Map(),business={async query(_sql,[networkId,tenantId,id]){const context=saved.get(id);return {rows:context&&context.networkId===networkId&&context.tenantId===tenantId?[{signing_context:context,status:'awaiting_authority'}]:[]};}};
    const codec=createWalwelTransferProof({key:Buffer.alloc(32,3),tenantId:'2',now:()=>now});
    const authority=createTonAuthority({db,business,networkId:'ton-mainnet',privateKey,rpc:{verifyNetworkIdentity:async()=>true},authorizeSetup:async()=>live,walwelTransferCodec:codec,preflight:async()=>preflight,now:()=>now});
    const context={networkId:'ton-mainnet',chainId:'-239',tenantId:'2',id:randomUUID(),rootId:randomUUID(),accountId:randomUUID(),accountIndex:0,operation:'sign',expiresAt:now+900000,
      from:'0:'+'11'.repeat(32),to:'0:'+'22'.repeat(32),amountAtomic:'1000000000',maxFeeAtomic:'100000000',asset:{id:'ton-mainnet:native',kind:'native'},requester:{kind:'tenant',tenantId:'2',credentialId:'2',scopes:['withdrawals:submit']}};
    saved.set(context.id,context);await authority.enqueue(context);
    assert.equal((await authority.grant(context)).status,'pending');
    await authority.review({id:context.id,tenantId:'2',action:'approve',reviewer:'second-admin',expiresAt:new Date(now+600000).toISOString()});
    await assert.rejects(authority.grant(context),{code:'TON_SIGNING_PREFLIGHT_REJECTED'});
    preflight=true;live=false;await assert.rejects(authority.grant(context),{code:'REQUESTER_AUTHORIZATION_REVOKED'});
    live=true;const approved=await authority.grant(context);assert.equal(approved.status,'approved');assert.equal(verifyCapability(publicKey,approved.capability,context,now).networkId,'ton-mainnet');
    const actionId=randomUUID(),userId=randomUUID(),walwel={...context,id:randomUUID(),idempotencyKey:'walwel:'+actionId,requester:{...context.requester,purpose:'walwel',walwelProof:'forged'}};
    saved.set(walwel.id,walwel);await authority.enqueue(walwel);
    await assert.rejects(authority.grant(walwel),{code:'WALWEL_TRANSFER_PROOF_REJECTED'});
    const transfer={...context,id:randomUUID(),idempotencyKey:'walwel:'+actionId,requester:{...context.requester,purpose:'walwel'}};
    transfer.requester.walwelProof=codec.issue({networkId:transfer.networkId,userId,actionId,rootId:transfer.rootId,accountId:transfer.accountId,accountIndex:0,idempotencyKey:transfer.idempotencyKey,
      from:transfer.from,to:transfer.to,amountAtomic:transfer.amountAtomic,assetId:transfer.asset.id,feeLimitAtomic:transfer.maxFeeAtomic,mfaStep:1,authVersion:'1'});
    saved.set(transfer.id,transfer);await authority.enqueue(transfer);
    const mfaApproved=await authority.grant(transfer);assert.equal(mfaApproved.walwelAuthorized,true);assert.equal(mfaApproved.status,'approved');
    assert.equal((await pg.query("SELECT count(*)::int AS n FROM ton_authority_audit WHERE action='walwel_user_mfa'")).rows[0].n,1);
    await authority.grant(transfer);assert.equal((await pg.query("SELECT count(*)::int AS n FROM ton_authority_audit WHERE action='walwel_user_mfa'")).rows[0].n,1);
  }finally{await pg.close();}
});
