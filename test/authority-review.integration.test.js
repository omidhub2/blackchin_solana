import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { reviewAuthorityRequest } from '../src/infrastructure/security/authority-review.js';
import { createAuthorityReviewServer } from '../src/infrastructure/security/authority-review-server.js';
import { hashPassword } from '../src/core/dashboard/dashboard-auth.service.js';
import { createTenantWithdrawalPolicyService, hashTenantWithdrawalRequest } from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';
import { decodeTotpSecret, totpCode } from '../src/infrastructure/security/totp.js';

test('independent review uses real PostgreSQL transactions, permissions, two administrators and MFA', async t => {
  const pg = new PGlite();
  const query = async (sql,params) => {
    const result = !params && sql.includes(';') ? (await pg.exec(sql)).at(-1) : await pg.query(sql,params);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  const db = { query,async connect(){return {query,release(){}};} };
  try {
    await pg.exec('CREATE ROLE "blackchin-authority" LOGIN;');
    await pg.exec(await readFile(new URL('../nitro/signer-server/authority-schema.sql',import.meta.url),'utf8'));
    const database=(await pg.query('SELECT current_database() AS name')).rows[0].name;
    await pg.exec((await readFile(new URL('../nitro/signer-server/authority-review-schema.sql',import.meta.url),'utf8')).replace('ON DATABASE blackchin_authority_mainnet','ON DATABASE "'+database+'"'));
    await pg.exec(await readFile(new URL('../nitro/signer-server/authority-collection-schema.sql',import.meta.url),'utf8'));
    const sender=Keypair.generate().publicKey,to=Keypair.generate().publicKey;
    const context={operation:'sign',tenantId:'1',hdWalletId:'1',network:'devnet',accountIndex:0,
      publicKey:sender.toBase58(),toPublicKey:to.toBase58(),lamports:100000,intentId:'withdrawal-review-intent-001'};
    const message=new Transaction({feePayer:sender,recentBlockhash:Keypair.generate().publicKey.toBase58()})
      .add(SystemProgram.transfer({fromPubkey:sender,toPubkey:to,lamports:100000})).serializeMessage().toString('base64');
    const reference='withdrawal-review-reference-001';
    const rpc={async getGenesisHash(){return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';},
      async isBlockhashValid(){return {value:true};},async getFeeForMessage(){return {value:5000};}};
    const authority=createIndependentAuthority({db,privateKey:generateKeyPairSync('ed25519').privateKey,rpc,reviewEnabled:true});
    const request={approvalReference:reference,context:{...context,message}};
    await t.test('missing grant queues durably and never returns a capability',async()=>{
      await assert.rejects(()=>authority(request),error=>error.code==='AUTHORITY_APPROVAL_PENDING');
      const row=(await pg.query('SELECT * FROM authority_review_requests')).rows[0];
      assert.equal(row.status,'pending');assert.deepEqual(row.reviewers,[]);
      assert.equal((await pg.query('SELECT * FROM signer_authority_approvals')).rows.length,0);
      await assert.rejects(()=>authority({...request,context:{...request.context,lamports:200000}}));
    });
    await t.test('Authority runtime cannot review its own requests or issue approvals',async()=>{
      await pg.exec('SET ROLE "blackchin-authority"');
      await assert.rejects(()=>pg.query("UPDATE authority_review_requests SET reviewers=ARRAY['forged'] WHERE reference=$1",[reference]),{code:'42501'});
      await assert.rejects(()=>pg.query("INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at) VALUES('forged',$1::jsonb,5000,now()+interval '1 minute')",[JSON.stringify(context)]),{code:'42501'});
      await pg.exec('RESET ROLE');
    });
    const origin='https://review.example:8443',seed='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',password='review-only-test-password';
    const users=await Promise.all(['admin1','admin2'].map(async username=>({username,role:username==='admin2'?'second_approver':'viewer',passwordHash:await hashPassword(password),totpSecret:seed})));
    const app=createAuthorityReviewServer({db,users,origin});
    const sessions={};
    await t.test('login requires password, MFA and correct origin; duplicate TOTP is rejected',async()=>{
      assert.equal((await app.inject({method:'GET',url:'/authority-review/requests'})).statusCode,401);
      assert.equal((await app.inject({method:'POST',url:'/authority-review/login',payload:{}})).statusCode,403);
      for(const username of ['admin1','admin2']){
        const currentCode=totpCode(decodeTotpSecret(seed),Math.floor(Date.now()/30000));
        const login=()=>app.inject({method:'POST',url:'/authority-review/login',headers:{origin},payload:{username,password,totp:currentCode}});
        const response=await login();assert.equal(response.statusCode,200,response.body);
        assert.equal(response.json().canApprove,username==='admin2');
        sessions[username]={origin,cookie:response.headers['set-cookie'].split(';')[0],'x-csrf-token':response.json().csrf};
        assert.equal((await login()).statusCode,401);
      }
    });
    await t.test('only the designated second administrator can approve with a chosen expiry',async()=>{
      const action=headers=>app.inject({method:'POST',url:'/authority-review/requests/'+reference+'/approve',headers,payload:{}});
      assert.equal((await action({...sessions.admin2,'x-csrf-token':'forged'})).statusCode,403);
      assert.equal((await action(sessions.admin1)).statusCode,403);
      assert.equal((await pg.query('SELECT * FROM signer_authority_approvals')).rows.length,0);
      const expiresAt=new Date(Date.now()+240000).toISOString();
      const result=await app.inject({method:'POST',url:'/authority-review/requests/'+reference+'/approve',headers:sessions.admin2,payload:{expiresAt}});
      assert.equal(result.json().status,'approved');assert.equal(result.json().grantExpiresAt,expiresAt);
      const grant=(await pg.query('SELECT * FROM signer_authority_approvals')).rows[0];
      assert.deepEqual(grant.context,context);
      assert.equal(new Date(grant.expires_at).toISOString(),expiresAt);
      assert.equal((await pg.query('SELECT * FROM authority_review_audit')).rows.length,1);
      assert.equal((await action(sessions.admin2)).statusCode,409);
    });
    await t.test('only approved transfer identity can receive capability; consumed financial grant cannot change message',async()=>{
      const capability=await authority(request);assert.equal(typeof capability.signature,'string');
      assert.deepEqual(await authority(request),capability);
      const changed=new Transaction({feePayer:sender,recentBlockhash:Keypair.generate().publicKey.toBase58()})
        .add(SystemProgram.transfer({fromPubkey:sender,toPubkey:to,lamports:100000})).serializeMessage().toString('base64');
      await assert.rejects(()=>authority({...request,context:{...request.context,message:changed}}));
    });
    await t.test('cached intent recovery is automatic only for the exact previously authorized signed message', async () => {
      const before=(await pg.query('SELECT count(*)::int AS n FROM authority_review_requests')).rows[0].n;
      const recovery={approvalReference:'withdrawal-recovery-fixture-001',context:{...request.context,operation:'lookup-intent'}};
      const result=await authority(recovery);
      const payload=JSON.parse(Buffer.from(result.payload,'base64').toString('utf8'));
      assert.equal(payload.operation,'lookup-intent');assert.equal(payload.intentId,context.intentId);
      assert.equal(payload.message,message);
      assert.equal((await pg.query('SELECT count(*)::int AS n FROM authority_review_requests')).rows[0].n,before);
      const changed=new Transaction({feePayer:sender,recentBlockhash:Keypair.generate().publicKey.toBase58()})
        .add(SystemProgram.transfer({fromPubkey:sender,toPubkey:to,lamports:100000})).serializeMessage().toString('base64');
      await assert.rejects(authority({...recovery,context:{...recovery.context,message:changed}}));
      await assert.rejects(authority({...recovery,context:{...recovery.context,tenantId:'2'}}));
      await assert.rejects(authority({...recovery,context:{...recovery.context,operation:'sign'}}));
    });
    await t.test('reject and expiration cannot issue a grant',async()=>{
      for(const suffix of ['rejected','expired']){
        const ref='review-'+suffix+'-00001';
        await pg.query('INSERT INTO authority_review_requests(reference,context,max_fee_lamports) VALUES($1,$2::jsonb,5000)',[ref,JSON.stringify(context)]);
        if(suffix==='rejected')await reviewAuthorityRequest(db,{reference:ref,reviewer:'admin2',action:'reject',isSecondApprover:true});
        else await pg.query("UPDATE authority_review_requests SET expires_at=now()-interval '1 second' WHERE reference=$1",[ref]);
        await assert.rejects(()=>reviewAuthorityRequest(db,{reference:ref,reviewer:'admin2',action:'approve',isSecondApprover:true}));
      }
    });
    await t.test('only the second manager may reject, and an invalid chosen expiry never creates a grant',async()=>{
      const ref='review-expiry-validation-001';
      await pg.query('INSERT INTO authority_review_requests(reference,context,max_fee_lamports) VALUES($1,$2::jsonb,5000)',[ref,JSON.stringify({...context,intentId:'expiry-validation-intent-001'})]);
      const decide=(who,action,body)=>app.inject({method:'POST',url:'/authority-review/requests/'+ref+'/'+action,headers:sessions[who],payload:body});
      assert.equal((await decide('admin1','reject',{})).statusCode,403);
      for(const expiresAt of ['invalid',new Date(Date.now()-1000).toISOString(),new Date(Date.now()+3600000).toISOString()]){
        assert.equal((await decide('admin2','approve',{expiresAt})).statusCode,409);
      }
      assert.equal((await pg.query('SELECT * FROM signer_authority_approvals WHERE reference=$1',[ref])).rows.length,0);
      assert.equal((await decide('admin2','reject',{})).json().status,'rejected');
    });
    await app.close();
    await t.test('application migration records durable stage history and preserves existing ambiguous withdrawals',async()=>{
      await pg.exec(`CREATE TABLE api_idempotency_keys(id bigserial PRIMARY KEY,operation text,status text,transaction_signature text);
        INSERT INTO api_idempotency_keys(operation,status) VALUES('withdrawal','processing')`);
      await pg.exec(await readFile(new URL('../migrations/0026_withdrawal_signing_workflow.sql',import.meta.url),'utf8'));
      assert.equal((await pg.query('SELECT status FROM api_idempotency_keys')).rows[0].status,'processing');
      await pg.exec("INSERT INTO api_idempotency_keys(operation,status) VALUES('withdrawal','processing'); UPDATE api_idempotency_keys SET workflow_stage='signed',transaction_signature='test-signature' WHERE id=2");
      const row=(await pg.query('SELECT * FROM api_idempotency_keys WHERE id=2')).rows[0];
      assert.equal(row.workflow_history.length,2);assert.equal(row.workflow_history[1].signature,'test-signature');
    });
    await t.test('resuming a consumed approval rechecks freeze and destination, retains one quota reservation, and cannot borrow another intent',async()=>{
      await pg.exec(`CREATE TABLE tenant_withdrawal_policies(tenant_id bigint,enabled boolean,emergency_frozen boolean,
        max_single_lamports bigint,max_daily_lamports bigint,max_weekly_lamports bigint,max_daily_count int,max_weekly_count int,policy_version bigint);
        INSERT INTO tenant_withdrawal_policies VALUES(1,true,false,100000,100000,100000,1,1,1);
        CREATE TABLE tenant_withdrawal_destinations(id bigint,tenant_id bigint,network text,asset text,destination_public_key text,status text);
        CREATE TABLE tenant_withdrawal_approvals(tenant_id bigint,credential_id bigint,approval_reference text,request_hash text,
          wallet_public_key text,destination_public_key text,network text,asset text,amount_lamports bigint,status text,expires_at timestamptz,consumed_at timestamptz);
        CREATE TABLE tenant_withdrawal_policy_events(tenant_id bigint,credential_id bigint,approval_reference text,idempotency_key text,
          decision text,reason_code text,request_hash text,wallet_public_key text,destination_public_key text,network text,amount_lamports bigint,
          policy_version bigint,correlation_id text,created_at timestamptz DEFAULT now());`);
      await pg.exec(`CREATE TABLE hd_wallets(id bigint,tenant_id bigint,status text,network text);
        CREATE TABLE wallet_accounts(id bigint,tenant_id bigint,hd_wallet_id bigint,public_key text,
          account_index int,status text,network text);`);
      const input={tenantId:'1',credentialId:'1',fromPublicKey:context.publicKey,toPublicKey:context.toPublicKey,
        amountLamports:'100000',network:'devnet',approvalReference:reference,idempotencyKey:context.intentId};
      input.requestHash=hashTenantWithdrawalRequest(input);
      await pg.query("INSERT INTO tenant_withdrawal_destinations VALUES(1,1,'devnet','SOL',$1,'active')",[context.toPublicKey]);
      await pg.query("INSERT INTO tenant_withdrawal_approvals VALUES(1,1,$1,$2,$3,$4,'devnet','SOL',100000,'approved',now()+interval '5 minutes',NULL)",
        [reference,input.requestHash,context.publicKey,context.toPublicKey]);
      const policy=createTenantWithdrawalPolicyService({db});
      const first = await policy.authorize(input); assert.equal(first.allowed,true,JSON.stringify(first));
      assert.equal((await policy.authorize({...input,resume:true})).allowed,true);
      assert.equal((await pg.query("SELECT count(*)::int AS n FROM tenant_withdrawal_policy_events WHERE decision='allowed'")).rows[0].n,1);
      assert.equal((await policy.authorize({...input,resume:true,idempotencyKey:'different-intent-001'})).allowed,false);
      await pg.exec('UPDATE tenant_withdrawal_policies SET emergency_frozen=true');
      assert.equal((await policy.authorize({...input,resume:true})).reasonCode,'EMERGENCY_FREEZE_ACTIVE');
      await pg.exec("UPDATE tenant_withdrawal_policies SET emergency_frozen=false;UPDATE tenant_withdrawal_destinations SET status='revoked'");
      assert.equal((await policy.authorize({...input,resume:true})).reasonCode,'DESTINATION_NOT_ALLOWLISTED');
      // A registered collection target does not need a separate manual allowlist entry.
      await pg.exec("INSERT INTO hd_wallets VALUES(1,1,'active','devnet'),(2,1,'active','devnet')");
      await pg.query("INSERT INTO wallet_accounts VALUES(1,1,1,$1,1,'active','devnet'),(2,1,1,$2,0,'active','devnet')",[context.publicKey,context.toPublicKey]);
      assert.equal((await policy.authorize({...input,resume:true})).allowed,true);
      await pg.exec('UPDATE wallet_accounts SET hd_wallet_id=2 WHERE id=2');
      assert.equal((await policy.authorize({...input,resume:true})).reasonCode,'DESTINATION_NOT_ALLOWLISTED');
      await pg.exec('UPDATE wallet_accounts SET hd_wallet_id=1 WHERE id=2;UPDATE wallet_accounts SET account_index=0 WHERE id=1');
      assert.equal((await policy.authorize({...input,resume:true})).reasonCode,'DESTINATION_NOT_ALLOWLISTED');
    });
  } finally { await pg.close(); }
});
