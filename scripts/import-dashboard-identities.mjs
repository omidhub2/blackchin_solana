// Invoked only as local postgres by the offline root bootstrap; stdin is encrypted.
import pg from 'pg';
import {readFileSync} from 'node:fs';
if(process.getuid?.()===0)throw new Error('Local PostgreSQL owner required');
const users=JSON.parse(readFileSync(0,'utf8'));
const db=new pg.Client({host:'/var/run/postgresql',database:'blackchin_authority_mainnet',user:'postgres'});
try{
  await db.connect();
  const exists=(await db.query("SELECT to_regclass('public.dashboard_identity_users') AS name")).rows[0].name;
  if(exists)throw new Error('Private identity schema exists; inspect migration state before continuing');
  await db.query(readFileSync(new URL('../nitro/signer-server/dashboard-identity-schema.sql',import.meta.url),'utf8'));
  await db.query('BEGIN');
  for(const user of users)await db.query(`INSERT INTO dashboard_identity_users(id,email,display_name,role,password_hash,totp_envelope,totp_last_step) VALUES($1,$2,$3,$4,$5,$6,$7)`,[user.id,user.email,user.display_name,user.role,user.password_hash,user.totp_envelope,user.totp_last_step]);
  await db.query('COMMIT');
  console.log('Existing dashboard identities imported into private local storage.');
}catch(error){await db.query('ROLLBACK').catch(()=>{});console.error('Private identity import stopped:',error.code??error.message);process.exitCode=1;}finally{await db.end();}
