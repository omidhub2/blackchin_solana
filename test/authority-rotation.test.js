import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';

function fixture(context) {
  const row={context,expires_at:new Date(Date.now()+300000),max_fee_lamports:5000,request_hash:null,capability:null};
  const db={async connect(){return {release(){},async query(sql,params){
    if(String(sql).startsWith('SELECT context'))return {rows:[row]};
    if(String(sql).startsWith('UPDATE signer_authority_approvals')){row.request_hash=params[1];row.capability=JSON.parse(params[2]);return {rowCount:1};}
    return {rows:[]};
  }};}};
  return {db,row};
}
const derive={operation:'derive',tenantId:'42',hdWalletId:'7',network:'devnet',accountIndex:0};
const reference='rotation-unit-approval-0001';

test('key rotation reissues a read-only derive grant under the new key',async()=>{
  const {db}=fixture(derive);
  const oldKey=generateKeyPairSync('ed25519');const newKey=generateKeyPairSync('ed25519');
  const old=createIndependentAuthority({db,privateKey:oldKey.privateKey,rpc:{}});
  const current=createIndependentAuthority({db,privateKey:newKey.privateKey,rpc:{}});
  const oldGrant=await old({approvalReference:reference,context:derive});
  assert.deepEqual(await old({approvalReference:reference,context:derive}),oldGrant);
  const next=await current({approvalReference:reference,context:derive});
  assert.notEqual(next.payload,oldGrant.payload);
  assert.equal(verify(null,Buffer.from(next.payload,'base64'),newKey.publicKey,Buffer.from(next.signature,'base64')),true);
  assert.deepEqual(await current({approvalReference:reference,context:derive}),next);
});

test('key rotation never reissues consumed financial authorization even if it was unexpired',async()=>{
  const from=Keypair.generate().publicKey;const to=Keypair.generate().publicKey;
  const tx=new Transaction({feePayer:from,recentBlockhash:Keypair.generate().publicKey.toBase58()})
    .add(SystemProgram.transfer({fromPubkey:from,toPubkey:to,lamports:42}));
  const context={...derive,operation:'sign',publicKey:from.toBase58(),toPublicKey:to.toBase58(),lamports:42,intentId:'rotation-unit-business-intent'};
  const {db,row}=fixture(context);
  const rpc={async getGenesisHash(){return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';},
    async isBlockhashValid(){return {value:true};},async getFeeForMessage(){return {value:5000};}};
  const oldKey=generateKeyPairSync('ed25519');const newKey=generateKeyPairSync('ed25519');
  const request={approvalReference:reference,context:{...context,message:tx.serializeMessage().toString('base64')}};
  const old=createIndependentAuthority({db,privateKey:oldKey.privateKey,rpc});
  const original=await old(request);
  const current=createIndependentAuthority({db,privateKey:newKey.privateKey,rpc});
  await assert.rejects(()=>current(request),/Independent authorization rejected/);
  assert.deepEqual(row.capability,original);
});
