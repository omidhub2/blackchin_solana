import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createCipher,createEnvKeyProvider} from '../src/infrastructure/security/hd-envelope.js';
import {reconcilePrivateIdentities} from '../src/infrastructure/security/dashboard-identity-resume.js';
function fixture(){
 const oldCipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')}));
 const privateCipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:randomBytes(32).toString('hex')}));
 const seed='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
 const source=[{id:'2',email:'admin2@example.com',display_name:'Second',role:'admin',password_hash:'unchanged-scrypt-hash',totp_last_step:200,totp_envelope:oldCipher.encrypt(seed,{aad:'dashboard_users:2:totp:v1'})}];
 const saved=[{...source[0],totp_last_step:100,totp_envelope:privateCipher.encrypt(seed,{aad:'dashboard_identity:2:totp:v1'})}];
 return {oldCipher,privateCipher,source,saved};
}
test('resuming preserves the imported credentials and key while advancing replay counters',()=>{
 const {source,saved,oldCipher,privateCipher}=fixture(),original=JSON.stringify(saved);
 assert.deepEqual(reconcilePrivateIdentities(source,saved,oldCipher,privateCipher),[{id:'2',totp_last_step:200}]);
 assert.equal(JSON.stringify(saved),original);
 saved[0].totp_last_step=300;
 assert.equal(reconcilePrivateIdentities(source,saved,oldCipher,privateCipher)[0].totp_last_step,300);
});
test('resuming rejects changed accounts, password hashes, MFA seeds and invalid counters',()=>{
 for(const mutation of [saved=>saved.pop(),saved=>saved[0].password_hash='changed',saved=>saved[0].email='other@example.com',saved=>saved[0].totp_last_step='invalid']){
  const f=fixture();mutation(f.saved);assert.throws(()=>reconcilePrivateIdentities(f.source,f.saved,f.oldCipher,f.privateCipher));
 }
 const f=fixture();f.saved[0].totp_envelope=f.privateCipher.encrypt('BCDEFGHIJKLMNOPQRSTUVWXYZ234567A',{aad:'dashboard_identity:2:totp:v1'});
 assert.throws(()=>reconcilePrivateIdentities(f.source,f.saved,f.oldCipher,f.privateCipher),/MFA identity changed/);
});
