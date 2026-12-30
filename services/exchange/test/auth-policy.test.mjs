import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {createWalwelAuth} from '../../../apps/walwel/server/auth.mjs';
import {createWalwelApp} from '../../../apps/walwel/server/app.mjs';
import {createCipher,createEnvKeyProvider} from '../../../src/infrastructure/security/hd-envelope.js';
import {decodeTotpSecret,totpCode} from '../../../src/infrastructure/security/totp.js';

test('Exchange permits entry before MFA enrollment, keeps financial guards and enrolled MFA, and preserves Wallet defaults',{skip:!process.env.EXCHANGE_TEST_DATABASE_URL},async()=>{
 const url=new URL(process.env.EXCHANGE_TEST_DATABASE_URL);assert.match(url.pathname,/_local$/);
 const db=new pg.Pool({connectionString:url.href,max:3});
 const options={db,cipher:createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')})),pepper:randomBytes(32).toString('hex')};
 const auth=createWalwelAuth({...options,allowPasswordLoginWithoutMfa:true}),strict=createWalwelAuth(options);
 const email=randomUUID()+'@example.invalid',password=randomBytes(16).toString('hex');let userId,app,calls=0;
 try{
  const registration=await auth.register({email,name:'Auth verification',password});userId=registration.user.id;
  assert.equal((await auth.login({email,password})).user.mfaEnabled,false);
  await assert.rejects(strict.login({email,password}),{code:'INVALID_LOGIN'});
  await auth.activate(await auth.authenticate(registration.token),{activationCode:registration.activationCode,backupConfirmed:true});
  const pending=await auth.login({email,password});assert.equal(pending.user.status,'pending_mfa');
  app=createWalwelApp({db,auth,wallets:{depositAddress:async()=>{calls++;return {}},overview:async()=>{calls++;return {roots:[],accounts:[]}}},origin:'https://exchange.example.test',application:'exchange'});
  let response=await app.inject({url:'/api/exchange/wallets',headers:{cookie:'__Host-exchange-session='+pending.token}});
  assert.equal(response.statusCode,403);assert.equal(response.json().error,'ACTIVATION_REQUIRED');assert.equal(calls,0);
  response=await app.inject({method:'POST',url:'/api/exchange/deposits/address',headers:{origin:'https://exchange.example.test','content-type':'application/json','x-csrf-token':pending.csrf,cookie:'__Host-exchange-session='+pending.token},payload:{}});assert.equal(response.statusCode,403);assert.equal(calls,0);
  const enrollment=await auth.setupMfa(await auth.authenticate(pending.token));
  const active=await auth.verifyEnrollment(await auth.authenticate(pending.token),totpCode(decodeTotpSecret(enrollment.secret),Math.floor(Date.now()/30000)));
  assert.equal(active.user.mfaEnabled,true);
  await assert.rejects(auth.login({email,password}),{code:'MFA_REQUIRED'});
  await assert.rejects(auth.login({email,password:'wrong-password'}),{code:'INVALID_LOGIN'});
  response=await app.inject({url:'/api/exchange/wallets',headers:{cookie:'__Host-exchange-session='+pending.token}});assert.equal(response.statusCode,401);
  response=await app.inject({url:'/api/exchange/wallets',headers:{cookie:'__Host-exchange-session='+active.token}});assert.equal(response.statusCode,200);assert.equal(calls,1);
 }finally{
  if(app)await app.close();
  if(userId){await db.query('DELETE FROM walwel_sessions WHERE user_id=$1',[userId]);await db.query('DELETE FROM walwel_audit WHERE user_id=$1',[userId]);await db.query('DELETE FROM walwel_users WHERE id=$1 AND email=$2',[userId,email]);}
  await db.end();
 }
});
