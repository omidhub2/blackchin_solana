import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { PGlite } from '@electric-sql/pglite';
import { createCollectionPolicy } from '../src/infrastructure/security/authority-collection-policy.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { reviewContext } from '../src/infrastructure/security/authority-review.js';
import { isSecondApprover, requireSecondApprover } from '../src/api/middleware/second-approver.js';

test('dashboard approval permissions have no admin-role or missing-configuration fallback',async()=>{
  const env={DASHBOARD_SECOND_APPROVER_EMAIL:'admin2@example.com'};
  assert.equal(isSecondApprover({role:'admin',email:'admin1@example.com'},env),false);
  assert.equal(isSecondApprover({role:'admin',email:'ADMIN2@example.com'},env),true);
  assert.equal(isSecondApprover({role:'viewer',email:'admin2@example.com'},env),false);
  assert.equal(isSecondApprover({role:'admin',email:'admin2@example.com'},{}),false);
  await assert.rejects(()=>requireSecondApprover({dashboard:{user:{role:'viewer',email:'admin2@example.com'}}}),error=>error.code==='SECOND_APPROVER_REQUIRED');
});

test('collection exception is verified against public signer identities and cannot authorize outward transfers',async t=>{
  const pg=new PGlite();
  const query=async(sql,params)=>{
    const result=!params&&sql.includes(';')?(await pg.exec(sql)).at(-1):await pg.query(sql,params);
    return {...result,rowCount:result.rows.length||result.affectedRows||0};
  };
  const db={query,async connect(){return {query,release(){}};}};
  try {
    await pg.exec('CREATE ROLE "blackchin-authority" LOGIN;');
    for(const filename of ['authority-schema.sql','authority-review-schema.sql','authority-collection-schema.sql','schema.sql']){
      let sql=await readFile(new URL('../nitro/signer-server/'+filename,import.meta.url),'utf8');
      const database=(await pg.query('SELECT current_database() AS name')).rows[0].name;
      sql=sql.replace('ON DATABASE blackchin_authority_mainnet','ON DATABASE "'+database+'"');
      await pg.exec(sql);
    }
    const keys=Array.from({length:5},()=>Keypair.generate().publicKey);
    for(const [tenant,wallet] of [['1','1'],['1','2'],['2','3']])await pg.query("INSERT INTO signer_roots(tenant_id,wallet_id,network,envelope) VALUES($1,$2,'devnet','{}')",[tenant,wallet]);
    for(const [tenant,wallet,index,key] of [['1','1',0,keys[0]],['1','1',1,keys[1]],['1','1',2,keys[2]],['1','2',0,keys[3]],['2','3',0,keys[4]]]){
      await pg.query('INSERT INTO signer_children(tenant_id,wallet_id,account_index,public_key) VALUES($1,$2,$3,$4)',[tenant,wallet,index,key.toBase58()]);
    }
    const database=(await pg.query('SELECT current_database() AS name')).rows[0].name;
    await pg.exec((await readFile(new URL('../nitro/signer-server/authority-public-registry.sql',import.meta.url),'utf8')).replace('ON DATABASE blackchin_signer_mainnet','ON DATABASE "'+database+'"'));
    const collection=createCollectionPolicy(db);
    const context={operation:'sign',tenantId:'1',hdWalletId:'1',network:'devnet',accountIndex:1,publicKey:keys[1].toBase58(),toPublicKey:keys[0].toBase58(),lamports:100000,intentId:'collection-test-intent-001'};
    await t.test('only nonzero child to its own active Child 0 qualifies',async()=>{
      assert.equal(await collection(context),true);
      for(const changed of [
        {accountIndex:0,publicKey:keys[0].toBase58(),toPublicKey:keys[1].toBase58()},
        {toPublicKey:keys[2].toBase58()},{toPublicKey:keys[3].toBase58()},
        {toPublicKey:keys[4].toBase58()},{toPublicKey:Keypair.generate().publicKey.toBase58()},
        {tenantId:'2'},{hdWalletId:'2'},{accountIndex:2},{network:'mainnet-beta'},
        {operation:'lookup-intent'}])assert.equal(await collection({...context,...changed}),false,JSON.stringify(changed));
      await pg.query("UPDATE signer_children SET active=false WHERE account_index=0 AND wallet_id='1'");
      assert.equal(await collection(context),false);
      await pg.query("UPDATE signer_children SET active=true WHERE account_index=0 AND wallet_id='1'");
    });
    await t.test('registry permission exposes public fields, never encrypted roots or signer responses',async()=>{
      await pg.exec('SET ROLE "blackchin-authority"');
      assert.equal(await collection(context),true);
      await assert.rejects(()=>pg.query('SELECT envelope FROM signer_roots'),{code:'42501'});
      await assert.rejects(()=>pg.query('SELECT response FROM signer_requests'),{code:'42501'});
      await assert.rejects(()=>pg.query('UPDATE signer_children SET active=false'),{code:'42501'});
      await pg.exec('RESET ROLE');
    });
    const rpc={async getGenesisHash(){return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';},async isBlockhashValid(){return {value:true};},async getFeeForMessage(){return {value:5000};}};
    const key=generateKeyPairSync('ed25519').privateKey;
    const authority=createIndependentAuthority({db,privateKey:key,rpc,reviewEnabled:true,collectionPolicy:collection});
    const message=ctx=>new Transaction({feePayer:keys[ctx.accountIndex],recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(SystemProgram.transfer({fromPubkey:keys[ctx.accountIndex],toPubkey:ctx.toPublicKey,lamports:ctx.lamports})).serializeMessage().toString('base64');
    await t.test('qualifying collection issues a durable grant without a review request',async()=>{
      const signed={...context,message:message(context)};
      const grant=await authority({approvalReference:'collection-test-reference-001',context:signed});
      assert.equal(typeof grant.signature,'string');
      assert.equal((await pg.query('SELECT * FROM authority_review_requests')).rows.length,0);
      assert.equal((await pg.query('SELECT authorization_mode FROM signer_authority_approvals')).rows[0].authorization_mode,'collection');
      // Removing the trusted registry cannot turn a collection grant into a manual grant.
      const withoutRegistry=createIndependentAuthority({db,privateKey:key,rpc,reviewEnabled:true});
      await assert.rejects(()=>withoutRegistry({approvalReference:'collection-test-reference-001',context:signed}));
    });
    await t.test('Child 0 outward, sibling and other HD destinations all enter the second-manager queue',async()=>{
      for(const [index,destination] of [[0,keys[1]],[1,keys[2]],[1,keys[3]],[1,keys[4]]]){
        const suffix=index+'-'+destination.toBase58();
        const ctx={...context,accountIndex:index,publicKey:keys[index].toBase58(),toPublicKey:destination.toBase58(),intentId:'review-intent-'+suffix};
        await assert.rejects(()=>authority({approvalReference:'review-ref-'+suffix,context:{...ctx,message:message(ctx)}}),error=>error.code==='AUTHORITY_APPROVAL_PENDING');
      }
      assert.equal((await pg.query('SELECT * FROM authority_review_requests')).rows.length,4);
    });
    await t.test('a forged collection database row cannot bypass independent destination verification',async()=>{
      const ctx={...context,toPublicKey:keys[2].toBase58(),intentId:'forged-collection-intent-001'};
      await pg.query('SELECT public.prepare_collection_approval($1,$2::jsonb)',['forged-collection-reference-001',JSON.stringify(reviewContext(ctx))]);
      await assert.rejects(()=>authority({approvalReference:'forged-collection-reference-001',context:{...ctx,message:message(ctx)}}));
    });
  }finally{await pg.close();}
});
