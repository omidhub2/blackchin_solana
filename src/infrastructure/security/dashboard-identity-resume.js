import {timingSafeEqual} from 'node:crypto';
// Prove this is the already-imported identity set. Never replace credentials or
// regenerate the private key. Original-provider logins can only advance steps.
export function reconcilePrivateIdentities(source,privateRows,oldCipher,privateCipher){
  const expected=source.filter(user=>user.totp_envelope);
  if(expected.length!==privateRows.length)throw new Error('Private identity set changed; inspect before resuming');
  return expected.map(user=>{
    const saved=privateRows.find(row=>String(row.id)===String(user.id));
    if(!saved||['email','display_name','role','password_hash'].some(key=>saved[key]!==user[key]))throw new Error('Private identity metadata changed; inspect before resuming');
    const decrypt=(cipher,envelope,aad)=>Buffer.from(cipher.decrypt(envelope.ciphertext,envelope.iv,envelope.authTag,{aad,keyVersion:envelope.keyVersion}),'utf8');
    let oldSeed,newSeed;
    try{
      oldSeed=decrypt(oldCipher,user.totp_envelope,`dashboard_users:${user.id}:totp:v1`);
      newSeed=decrypt(privateCipher,saved.totp_envelope,`dashboard_identity:${user.id}:totp:v1`);
      if(oldSeed.length!==newSeed.length||!timingSafeEqual(oldSeed,newSeed))throw new Error('MFA identity changed; inspect before resuming');
    }finally{oldSeed?.fill(0);newSeed?.fill(0);}
    const values=[user.totp_last_step,saved.totp_last_step].map(value=>value===null||value===undefined?-1:Number(value));
    if(values.some(value=>!Number.isSafeInteger(value)||value < -1))throw new Error('Invalid MFA replay counter');
    return {id:String(user.id),totp_last_step:Math.max(...values)};
  });
}
