import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Keypair } from '@solana/web3.js';
import { createRemoteAccounts } from '../src/core/tenant-wallets/remote-accounts.js';
import { transitionRemoteWallet } from '../src/core/tenant-wallets/remote-lifecycle.js';
import { insertRemoteHdWalletForTenant } from '../src/infrastructure/database/tenant-wallet.repository.js';

const enabled = process.env.RUN_HARDENING_DB_TESTS === '1';
test('remote batches resume allocated indexes after outage without holding root locks', {skip:!enabled}, async()=>{
 const db = new pg.Pool({connectionString:process.env.DATABASE_URL,max:4});
 try {
  const tenant = (await db.query("INSERT INTO tenants(tenant_code,display_name,status) VALUES($1,'Hardening test','active') RETURNING id",['batch_'+randomUUID().replaceAll('-','').slice(0,20)])).rows[0];
  const root = await insertRemoteHdWalletForTenant(db,String(tenant.id),{network:'devnet'});
  await db.query("UPDATE hd_wallets SET status='active' WHERE id=$1",[root.id]);
  const keys = [Keypair.generate().publicKey.toBase58(),Keypair.generate().publicKey.toBase58()];
  let fail = true;
  const custody = {async execute(context){
   const client=await db.connect();
   try { await client.query('BEGIN'); await client.query('SELECT id FROM hd_wallets WHERE id=$1 FOR UPDATE NOWAIT',[root.id]); await client.query('ROLLBACK'); } finally {client.release();}
   if(fail && context.accountIndex===1){fail=false;throw new Error('signer unavailable');}
   return {publicKey:keys[context.accountIndex]};
  }};
  const input={db,custody,tenantId:String(tenant.id),hdWalletId:root.id,count:2};
  await assert.rejects(createRemoteAccounts(input),/unavailable/);
  assert.equal((await db.query('SELECT next_account_index::int FROM hd_wallets WHERE id=$1',[root.id])).rows[0].next_account_index,2);
  assert.equal((await createRemoteAccounts(input)).accounts.length,2);
  assert.equal((await db.query('SELECT next_account_index::int FROM hd_wallets WHERE id=$1',[root.id])).rows[0].next_account_index,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM wallet_accounts WHERE hd_wallet_id=$1',[root.id])).rows[0].n,2);
  const wallet={id:root.id,network:'devnet'};
  const request={db,tenantId:String(tenant.id),wallet,status:'active',approvalReference:'lifecycle-test-approval-0001'};
  await assert.rejects(transitionRemoteWallet({...request,custody:{execute:async()=>{throw new Error('outage');}}}),/outage/);
  assert.equal((await db.query('SELECT status FROM hd_wallets WHERE id=$1',[root.id])).rows[0].status,'disabled');
  await transitionRemoteWallet({...request,custody:{execute:async()=>({active:true})}});
  assert.equal((await db.query('SELECT status FROM hd_wallets WHERE id=$1',[root.id])).rows[0].status,'active');
 } finally {await db.end();}
});
