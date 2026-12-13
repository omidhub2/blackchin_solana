import { createTenantWithdrawalService } from '../src/core/withdrawals/tenant-withdrawal.service.js';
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
  const credential = (await db.query("INSERT INTO tenant_api_credentials(tenant_id,key_prefix,secret_hash) VALUES($1,$2,$3) RETURNING id",[tenant.id,'test_'+randomUUID().replaceAll('-','').slice(0,20),Buffer.alloc(32,1)])).rows[0];
  // Real PostgreSQL rollback after ledger/idempotency writes, with an injected
  // outbox storage outage. A signature exists, so retry must stay locked.
  const failingDb = {query:(...args)=>db.query(...args), async connect(){
    const client=await db.connect();
    return {release:()=>client.release(),query(sql,params){
      if(String(sql).includes('INSERT INTO webhook_outbox')) throw new Error('simulated outbox outage');
      return client.query(sql,params);
    }};
  }};
  let broadcasts=0;
  const signature='5'.repeat(88);
  const service=createTenantWithdrawalService({db:failingDb,network:'devnet',commitment:'confirmed',
    remoteWalletSigner:{forWallet:()=>async()=>Buffer.alloc(64)},tenantWithdrawalPolicy:{authorize:async()=>true},
    rpc:{getBalance:async()=>({lamports:'1000000000',network:'devnet'}),estimateTransfer:async()=>({}),async sendSolWithSigner({onSigned}){
      await onSigned({signature});broadcasts++;
      return {signature,network:'devnet',from:keys[0],to:keys[1],amountLamports:'1000',amountSol:'0.000001',feeLamports:'5000',feeSol:'0.000005',slot:1,confirmationStatus:'confirmed'};
    }}});
  const withdrawal={tenantId:String(tenant.id),credentialId:String(credential.id),idempotencyKey:'test-atomic-'+randomUUID(),fromPublicKey:keys[0],toPublicKey:keys[1],amountSol:'0.000001',approvalReference:'atomic-outbox-approval-0001'};
  await assert.rejects(service.submit(withdrawal),error=>error.code==='WITHDRAWAL_RECONCILIATION_REQUIRED');
  const reservation=(await db.query('SELECT status,transaction_signature FROM api_idempotency_keys WHERE tenant_id=$1 AND idempotency_key=$2',[tenant.id,withdrawal.idempotencyKey])).rows[0];
  assert.equal(reservation.status,'processing');assert.equal(reservation.transaction_signature,signature);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM blockchain_transactions WHERE tenant_id=$1 AND direction='withdrawal'",[tenant.id])).rows[0].n,0);
  await assert.rejects(service.submit(withdrawal),error=>error.code==='IDEMPOTENCY_IN_PROGRESS');
  assert.equal(broadcasts,1);

 } finally {await db.end();}
});
