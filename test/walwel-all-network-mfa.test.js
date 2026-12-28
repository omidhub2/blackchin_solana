import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createEvmAuthority} from '../services/evm/authority.mjs';
import {createTronAuthority} from '../services/tron/authority.mjs';
import {createTonAuthority} from '../services/ton/authority.mjs';
import {createWalwelTransferProof} from '../src/infrastructure/security/walwel-transfer-proof.js';

for(const [networkId,chainId,family,createAuthority] of [
 ['bsc-mainnet','56','evm',createEvmAuthority],['ethereum-mainnet','1','evm',createEvmAuthority],
 ['polygon-mainnet','137','evm',createEvmAuthority],['tron-mainnet','tron-mainnet','tron',createTronAuthority],
 ['ton-mainnet','-239','ton',createTonAuthority]
])test(networkId+' requires customer MFA and never downgrades a wallet action into administrator review',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec(await readFile(new URL('../services/'+family+'/sql/authority.sql',import.meta.url),'utf8'));
 await pg.query('INSERT INTO '+family+'_authority_instance(network_id,chain_id) VALUES($1,$2)',[networkId,chainId]);
 const db={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
 const now=1800000000000,keys=generateKeyPairSync('ed25519'),saved=new Map(),codec=createWalwelTransferProof({key:Buffer.alloc(32,7),tenantId:'2',now:()=>now});
 const business={query:async(sql,[network,tenant,id])=>{const context=saved.get(id);return {rows:context&&network===context.networkId&&tenant===context.tenantId?[{signing_context:context,status:'awaiting_authority'}]:[]};}};
 const authority=createAuthority({db,business,networkId,privateKey:keys.privateKey,rpc:{verifyNetworkIdentity:async()=>true},authorizeSetup:async()=>true,walwelTransferCodec:codec,preflight:async()=>true,now:()=>now});
 function transfer(){
  const actionId=randomUUID(),userId=randomUUID();
  const context={networkId,chainId,tenantId:'2',id:randomUUID(),rootId:randomUUID(),accountId:randomUUID(),accountIndex:0,idempotencyKey:'walwel:'+actionId,operation:'sign',expiresAt:now+600000,from:'source',to:'recipient',asset:{id:networkId+':native',kind:'native'},amountAtomic:'1000',maxFeeAtomic:'1000',...(family==='tron'?{maxFeeSun:'1000'}:{}),requester:{kind:'tenant',purpose:'walwel',tenantId:'2',credentialId:'1',scopes:['withdrawals:submit']}};
  context.requester.walwelProof=codec.issue({networkId,userId,actionId,rootId:context.rootId,accountId:context.accountId,accountIndex:0,idempotencyKey:context.idempotencyKey,from:context.from,to:context.to,amountAtomic:context.amountAtomic,assetId:context.asset.id,feeLimitAtomic:'1000',mfaStep:1,authVersion:'1'});
  return context;
 }
 const valid=transfer();saved.set(valid.id,valid);await authority.enqueue(valid);
 const response=await authority.grant(valid);assert.equal(response.status,'approved');assert.equal(response.walwelAuthorized,true);
 const approved=(await db.query('SELECT reviewer FROM '+family+'_authority_requests WHERE id=$1',[valid.id])).rows[0];assert.match(approved.reviewer,/^walwel_user:/);
 for(const remove of ['purpose','proof','both']){
  const invalid=transfer();if(remove!=='proof')delete invalid.requester.purpose;if(remove!=='purpose')delete invalid.requester.walwelProof;
  saved.set(invalid.id,invalid);await authority.enqueue(invalid);
  await assert.rejects(authority.grant(invalid),{code:'WALWEL_TRANSFER_PROOF_REJECTED'});
  assert.notEqual((await db.query('SELECT status FROM '+family+'_authority_requests WHERE id=$1',[invalid.id])).rows[0].status,'approved');
 }
 const corporate=transfer();corporate.idempotencyKey='corporate-reference';corporate.requester={kind:'tenant',tenantId:'2',credentialId:'1',scopes:['withdrawals:submit']};
 saved.set(corporate.id,corporate);await authority.enqueue(corporate);assert.equal((await authority.grant(corporate)).status,'pending');
});
