import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createCipher,createEnvKeyProvider} from '../src/infrastructure/security/hd-envelope.js';
import {decodeTotpSecret,totpCode} from '../src/infrastructure/security/totp.js';
import {reencryptIdentityUsers} from '../scripts/configure-unified-review.mjs';
import {hashPassword} from '../src/core/dashboard/dashboard-auth.service.js';
import {createDashboardReviewIdentity} from '../src/infrastructure/security/dashboard-review-identity.js';
import {createUnifiedAuthorityReviewServer} from '../src/infrastructure/security/unified-authority-review-server.js';

async function database(){const pg=new PGlite();const query=async(sql,params)=>{const r=!params&&sql.includes(';')?(await pg.exec(sql)).at(-1):await pg.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0};};return {pg,db:{query,async connect(){return {query,release(){}};}}};}
test('existing dashboard MFA sessions authorize second-admin review without new accounts or identity writes',async t=>{
  const main=await database(),authority=await database();let now=Date.now();let app;
  const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')}));
  const seed='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',secret=decodeTotpSecret(seed);
  const sha=value=>createHash('sha256').update(value).digest();
  const readToken=randomBytes(32).toString('hex'),password='Existing-long-password-2026',passwordHash=await hashPassword('Existing-long-password-2026');let csrf;const tokens=[],csrfTokens=[];
  const prefix='/api/v1/dashboard/independent-approvals';
  const headers=i=>({cookie:'bc_dashboard_session='+tokens[i],origin:'https://dashboard.example.com','x-csrf-token':csrfTokens[i]});
  try{
    await main.pg.exec(`CREATE TABLE dashboard_users(id bigint PRIMARY KEY,email text,display_name text,role text,status text,password_hash text,totp_envelope jsonb,totp_last_step bigint);
      CREATE TABLE dashboard_sessions(token_hash bytea PRIMARY KEY,csrf_token_hash bytea,user_id bigint REFERENCES dashboard_users(id),expires_at timestamptz,revoked_at timestamptz,mfa_verified boolean);`);
    for(let i=0;i<2;i++){
      await main.pg.query("INSERT INTO dashboard_users VALUES($1,$2,'Admin','admin','active','unified-identity-managed','{}',NULL)",[i+1,'admin'+(i+1)+'@example.com']);
    }
    await main.pg.exec(await readFile(new URL('../migrations/0027_dashboard_authority_identity.sql',import.meta.url),'utf8'));
    await main.pg.exec('SET ROLE blackchin_dashboard_review_reader');
    await t.test('identity role reads only the limited view and cannot mint sessions, modify users or read passwords',async()=>{
      assert.equal((await main.db.query('SELECT user_id FROM dashboard_authority_users')).rowCount,2);
      for(const sql of ['SELECT password_hash FROM dashboard_users','SELECT * FROM dashboard_sessions',"UPDATE dashboard_users SET role='admin'",'DELETE FROM dashboard_sessions'])await assert.rejects(()=>main.db.query(sql),e=>e.code==='42501');
    });
    await authority.pg.exec('CREATE ROLE "blackchin-authority" LOGIN');
    for(const file of ['authority-schema.sql','authority-review-schema.sql','authority-collection-schema.sql','dashboard-identity-schema.sql']){
      const name=(await authority.pg.query('SELECT current_database() AS name')).rows[0].name;
      await authority.pg.exec((await readFile(new URL('../nitro/signer-server/'+file,import.meta.url),'utf8')).replace('ON DATABASE blackchin_authority_mainnet','ON DATABASE "'+name+'"'));
    }
    for(let i=0;i<2;i++){
      const envelope=cipher.encrypt(seed,{aad:'dashboard_identity:'+(i+1)+':totp:v1'});
      await authority.pg.query('INSERT INTO dashboard_identity_users(id,email,display_name,role,password_hash,totp_envelope,totp_last_step) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',
        [String(i+1),'admin'+(i+1)+'@example.com','Admin','admin',passwordHash,JSON.stringify(envelope),Math.floor(now/30000)-1]);
    }
    await t.test('review role cannot replace identity passwords, MFA seeds or users',async()=>{
      await authority.pg.exec('SET ROLE "blackchin-authority-review"');
      for(const sql of ["UPDATE dashboard_identity_users SET password_hash='forged'", "UPDATE dashboard_identity_users SET totp_envelope='{}'", "DELETE FROM dashboard_identity_users"])
        await assert.rejects(()=>authority.db.query(sql),e=>e.code==='42501');
      await authority.pg.exec('RESET ROLE');
    });
    const identity=createDashboardReviewIdentity({identityDb:main.db,authorityDb:authority.db,cipher,secondApproverEmail:'admin2@example.com',now:()=>now});
    app=createUnifiedAuthorityReviewServer({db:authority.db,identity,origin:'https://dashboard.example.com',readToken,now:()=>now});
    await t.test('existing passwords and Authenticator login issue private sessions without new enrollment',async()=>{
      for(let i=0;i<2;i++){
        const result=await app.inject({method:'POST',url:'/api/v1/dashboard/auth/login',headers:{origin:'https://dashboard.example.com'},payload:{email:'admin'+(i+1)+'@example.com',password,totp:totpCode(secret,Math.floor(now/30000))}});
        assert.equal(result.statusCode,200,result.body);
        const cookie=result.headers['set-cookie'].find(c=>c.startsWith('bc_dashboard_session='));
        tokens[i]=cookie.split(';')[0].split('=')[1];csrf=result.json().csrfToken;csrfTokens[i]=csrf;
        assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);
      }
    });
    await t.test('private enrollment health requires the bridge credential',async()=>{
      assert.equal((await app.inject({method:'POST',url:'/internal/health'})).statusCode,401);
      const health=await app.inject({method:'POST',url:'/internal/health',headers:{authorization:'Bearer '+readToken}});
      assert.deepEqual(health.json(),{ready:true});
    });
    const context={operation:'sign',tenantId:'1',hdWalletId:'1',network:'mainnet-beta',accountIndex:0,publicKey:'source',toPublicKey:'destination',lamports:100000,intentId:'withdrawal-unified-test-001'};
    const ref='withdrawal-unified-ref-001';
    await authority.db.query("INSERT INTO authority_review_requests(reference,context,max_fee_lamports) VALUES($1,$2::jsonb,5000)",[ref,JSON.stringify(context)]);
    await t.test('notification count uses the authenticated private queue without granting review permission',async()=>{
      assert.equal((await app.inject({url:prefix+'/notifications'})).statusCode,401);
      for(let i=0;i<2;i++){
        const response=await app.inject({url:prefix+'/notifications',headers:headers(i)});
        assert.equal(response.statusCode,200,response.body);
        assert.equal(response.json().count,1);assert.equal(response.json().items[0].reference,ref);
        assert.equal(response.json().canApprove,i===1);
      }
    });
    await t.test('same dashboard session works and viewer cannot elevate through headers or request body',async()=>{
      assert.equal((await app.inject({url:prefix+'/requests'})).statusCode,401);
      assert.equal((await app.inject({url:prefix+'/session',headers:headers(0)})).json().canApprove,false);
      assert.equal((await app.inject({url:prefix+'/session',headers:headers(1)})).json().canApprove,true);
      const denied=await app.inject({method:'POST',url:prefix+'/requests/'+ref+'/approve',headers:{...headers(0),'x-reviewer-email':'admin2@example.com'},payload:{totp:totpCode(secret,Math.floor(now/30000)),expiresAt:new Date(now+120000).toISOString()}});
      assert.equal(denied.statusCode,403);assert.equal((await authority.db.query('SELECT * FROM signer_authority_approvals')).rowCount,0);
    });
    const payload=()=>({totp:totpCode(secret,Math.floor(now/30000)),expiresAt:new Date(Date.now()+120000).toISOString()});
    await t.test('Origin, session CSRF and fresh MFA are mandatory before deciding',async()=>{
      for(const changed of [{origin:'https://evil.example.com'},{'x-csrf-token':'wrong'}]){
        assert.equal((await app.inject({method:'POST',url:prefix+'/requests/'+ref+'/approve',headers:{...headers(1),...changed},payload:payload()})).statusCode,403);
      }
      const loginStep=Math.floor(now/30000);
      assert.equal((await app.inject({method:'POST',url:prefix+'/requests/'+ref+'/approve',headers:headers(1),payload:{...payload(),totp:totpCode(secret,loginStep)}})).statusCode,401);
      assert.equal((await authority.db.query('SELECT * FROM signer_authority_approvals')).rowCount,0);
    });
    now+=30000;
    await t.test('decision uses the second administrator existing Authenticator and records chosen expiry',async()=>{
      const response=await app.inject({method:'POST',url:prefix+'/requests/'+ref+'/approve',headers:headers(1),payload:payload()});
      assert.equal(response.statusCode,200,response.body);assert.equal(response.json().status,'approved');
      assert.equal((await app.inject({url:prefix+'/notifications',headers:headers(1)})).json().count,0);
      const row=(await authority.db.query('SELECT * FROM signer_authority_approvals WHERE reference=$1',[ref])).rows[0];
      assert.deepEqual(row.context,context);
      const audit=(await authority.db.query('SELECT * FROM authority_review_audit')).rows[0];assert.equal(audit.reviewer,'admin2@example.com');assert.ok(audit.details.grantExpiresAt);
      assert.equal((await app.inject({method:'POST',url:prefix+'/requests/'+ref+'/reject',headers:headers(1),payload:{totp:payload().totp}})).statusCode,401);
    });
    await t.test('concurrent reuse of a code can consume only one decision step',async()=>{
      now+=30000;const who=await identity.authenticate(headers(1).cookie),code=totpCode(secret,Math.floor(now/30000));
      const results=await Promise.allSettled([identity.consumeMfa(who,code),identity.consumeMfa(who,code)]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    });
    await t.test('forged core sessions are rejected, bridge cannot mint sessions, and logout/disable are live',async()=>{
      const forged=randomBytes(32).toString('base64url');
      await main.pg.exec('RESET ROLE');
      await main.pg.query("INSERT INTO dashboard_sessions VALUES($1,$2,2,now()+interval '1 hour',NULL,true)",[sha(forged),sha(csrfTokens[1])]);
      await main.pg.exec('SET ROLE blackchin_dashboard_review_reader');
      assert.equal((await app.inject({url:prefix+'/requests',headers:{cookie:'bc_dashboard_session='+forged}})).statusCode,401);
      assert.equal((await app.inject({method:'POST',url:'/internal/session',headers:{authorization:'Bearer '+readToken},payload:{token:forged}})).statusCode,401);
      const bridge=await app.inject({method:'POST',url:'/internal/session',headers:{authorization:'Bearer '+readToken},payload:{token:tokens[1]}});
      assert.equal(bridge.statusCode,200);
      assert.equal(JSON.stringify(bridge.json()).includes('totp_envelope'),false);
      assert.equal(JSON.stringify(bridge.json()).includes('password_hash'),false);
      assert.equal((await app.inject({method:'POST',url:'/api/v1/dashboard/auth/logout',headers:headers(1),payload:{}})).statusCode,200);
      assert.equal((await app.inject({url:prefix+'/requests',headers:headers(1)})).statusCode,401);
      now+=30000;
      const logged=await identity.login({email:'admin2@example.com',password,totp:totpCode(secret,Math.floor(now/30000))});tokens[1]=logged.token;csrfTokens[1]=logged.csrfToken;
      await main.pg.exec("RESET ROLE; UPDATE dashboard_users SET status='disabled' WHERE id=2; SET ROLE blackchin_dashboard_review_reader");
      await assert.rejects(()=>identity.health());
      assert.equal((await app.inject({url:prefix+'/requests',headers:headers(1)})).statusCode,401);
    });

  }finally{secret.fill(0);await app?.close();await main.pg.close();await authority.pg.close();}
});

test('identity handoff retains passwords and MFA while retiring API-readable encryption',()=>{
  const oldCipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')}));
  const newCipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')}));
  const seed='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const original={id:'2',password_hash:'existing-scrypt-hash',totp_last_step:123,totp_envelope:oldCipher.encrypt(seed,{aad:'dashboard_users:2:totp:v1'})};
  const migrated=reencryptIdentityUsers([original],oldCipher,newCipher)[0],e=migrated.totp_envelope;
  assert.equal(migrated.password_hash,original.password_hash);assert.equal(migrated.totp_last_step,123);
  assert.equal(newCipher.decrypt(e.ciphertext,e.iv,e.authTag,{aad:'dashboard_identity:2:totp:v1',keyVersion:e.keyVersion}),seed);
  assert.throws(()=>oldCipher.decrypt(e.ciphertext,e.iv,e.authTag,{aad:'dashboard_identity:2:totp:v1',keyVersion:e.keyVersion}));
});
