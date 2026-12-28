import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createTenantWithdrawalPolicyService,hashTenantWithdrawalRequest} from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

const from='11111111111111111111111111111111',to='Stake11111111111111111111111111111111111111';
test('Walwel SOL consumes exact one-time approvals without a corporate budget; corporate and invalid approvals still fail closed',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 const query=async(sql,params)=>{const r=await pg.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
 const db={query,connect:async()=>({query,release(){}})};
 await pg.exec(`CREATE TABLE tenants(id bigint PRIMARY KEY,status text);
 CREATE TABLE tenant_api_credentials(id bigint,tenant_id bigint,status text,revoked_at timestamptz,expires_at timestamptz,scopes text[],PRIMARY KEY(tenant_id,id));
 CREATE TABLE api_idempotency_keys(tenant_id bigint,idempotency_key text,PRIMARY KEY(tenant_id,idempotency_key));
 CREATE TABLE hd_wallets(id bigint,tenant_id bigint,network text,status text);
 CREATE TABLE wallet_accounts(id bigint,tenant_id bigint,hd_wallet_id bigint,public_key text,network text,status text,account_index bigint);
 INSERT INTO tenants VALUES(2,'active');
 INSERT INTO tenant_api_credentials VALUES(1,2,'active',NULL,NULL,ARRAY['withdrawals:submit']);
 INSERT INTO hd_wallets VALUES(3,2,'mainnet-beta','active');
 INSERT INTO wallet_accounts VALUES(4,2,3,'${from}','mainnet-beta','active',0);`);
 await pg.exec(await readFile(new URL('../migrations/0012_tenant_withdrawal_policy_foundation.sql',import.meta.url),'utf8'));
 let recipientBalance='1000000';
 const rpc={getBalance:async()=>({lamports:recipientBalance,network:'mainnet-beta'})};
 const wallet=createTenantWithdrawalPolicyService({db,rpc,walwelCustomer:true}),corporate=createTenantWithdrawalPolicyService({db,rpc});
 function input(reference='walwel-approval:'+randomUUID()){
  const request={fromPublicKey:from,toPublicKey:to,amountLamports:'100000',network:'mainnet-beta',approvalReference:reference};
  return {...request,tenantId:'2',credentialId:'1',idempotencyKey:reference.replace('walwel-approval:','walwel-withdrawal:'),requestHash:hashTenantWithdrawalRequest(request)};
 }
 function issue(service,r){return service.issueApproval({...r,walletPublicKey:r.fromPublicKey,destinationPublicKey:r.toPublicKey,issuer:'tenant_credential:1',issuerEventId:randomUUID(),expiresAt:new Date(Date.now()+60000)});}
 async function reserve(r){await query('INSERT INTO api_idempotency_keys VALUES(2,$1)',[r.idempotencyKey]);}
 for(const state of ['missing','disabled','frozen','zero_limits']){
  await pg.exec('DELETE FROM tenant_withdrawal_policies');
  if(state!=='missing')await query(`INSERT INTO tenant_withdrawal_policies(tenant_id,enabled,emergency_frozen,freeze_reason) VALUES(2,$1,$2,'fixture')`,[state!=='disabled',state==='frozen']);
  const r=input();await issue(wallet,r);await reserve(r);
  assert.equal((await wallet.authorize(r)).allowed,true,state);
  assert.equal((await query('SELECT status FROM tenant_withdrawal_approvals WHERE approval_reference=$1',[r.approvalReference])).rows[0].status,'consumed');
  assert.equal((await wallet.authorize(r)).reasonCode,'APPROVAL_INVALID_OR_MISMATCHED');
  assert.equal((await wallet.authorize({...r,resume:true})).allowed,true);
  assert.equal((await query("SELECT count(*)::int AS count FROM tenant_withdrawal_policy_events WHERE idempotency_key=$1 AND decision='allowed'",[r.idempotencyKey])).rows[0].count,1);
  const ordinary=input('corporate-'+randomUUID());
  const code=state==='zero_limits'?'WITHDRAWAL_DESTINATION_NOT_ACTIVE':'WITHDRAWAL_POLICY_NOT_READY';
  await assert.rejects(issue(corporate,ordinary),{code});
  await assert.rejects(issue(wallet,ordinary),{code});
 }
 await pg.exec('DELETE FROM tenant_withdrawal_policies');
 const invalid=input();await issue(wallet,invalid);await reserve(invalid);
 assert.equal((await corporate.authorize(invalid)).reasonCode,'POLICY_NOT_CONFIGURED');
 const changed={...invalid,toPublicKey:from};changed.requestHash=hashTenantWithdrawalRequest(changed);
 assert.equal((await wallet.authorize(changed)).reasonCode,'APPROVAL_INVALID_OR_MISMATCHED');
 await query("UPDATE tenant_withdrawal_approvals SET status='revoked' WHERE approval_reference=$1",[invalid.approvalReference]);
 assert.equal((await wallet.authorize(invalid)).allowed,false);
 const mismatch=input();await issue(wallet,mismatch);mismatch.idempotencyKey='walwel-withdrawal:'+randomUUID();await reserve(mismatch);
 assert.equal((await wallet.authorize(mismatch)).reasonCode,'POLICY_NOT_CONFIGURED');
 recipientBalance='0';await assert.rejects(issue(wallet,input()),{code:'RECIPIENT_INITIAL_FUNDING_REQUIRED'});
 recipientBalance='1000000';await pg.exec("UPDATE wallet_accounts SET status='disabled'");
 await assert.rejects(issue(wallet,input()),{code:'WITHDRAWAL_WALLET_NOT_FOUND'});
});
