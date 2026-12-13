// Private local PostgreSQL owner only. Inspect output is captured by the root
// caller, never inherited to the terminal. Sync stdin contains IDs/steps only.
import pg from 'pg';
import {readFileSync} from 'node:fs';
if(process.getuid?.()===0)throw new Error('Local PostgreSQL owner required');
const mode=process.argv[2];if(!['inspect','sync-steps'].includes(mode))throw new Error('Explicit private identity operation required');
const db=new pg.Client({host:'/var/run/postgresql',database:'blackchin_authority_mainnet',user:'postgres',statement_timeout:5000,lock_timeout:3000});
try{
 await db.connect();
 if(mode==='inspect'){
  const users=(await db.query('SELECT id,email,display_name,role,password_hash,totp_envelope,totp_last_step FROM dashboard_identity_users ORDER BY id')).rows;
  const count=Number((await db.query('SELECT count(*) AS count FROM dashboard_identity_sessions')).rows[0].count);
  process.stdout.write(JSON.stringify({users,sessionCount:count}));
 }else{
  const steps=JSON.parse(readFileSync(0,'utf8'));
  await db.query('BEGIN');
  for(const row of steps){
   if(typeof row.id!=='string'||!Number.isSafeInteger(row.totp_last_step)||row.totp_last_step < -1)throw new Error('Invalid private identity step');
   const result=await db.query('UPDATE dashboard_identity_users SET totp_last_step=GREATEST(coalesce(totp_last_step,-1),$2) WHERE id=$1',[row.id,row.totp_last_step]);
   if(result.rowCount!==1)throw new Error('Private identity disappeared');
  }
  await db.query('COMMIT');console.log('Existing private identity replay counters synchronized. Credentials and keys preserved.');
 }
}catch(error){await db.query('ROLLBACK').catch(()=>{});console.error('Private identity maintenance stopped:',error.code??'Identity state requires inspection');process.exitCode=1;}finally{await db.end();}
