// Offline rollback only. Restores original credentials without resurrecting sessions.
import {readFileSync,statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {parseEnv} from 'node:util';
import pg from 'pg';
if(process.getuid?.()!==0)throw new Error('Root maintenance required');
for(const unit of ['blackchin-api','blackchin-web','blackchin-authority','blackchin-signer','blackchin-authority-review','blackchin-dashboard-authority-review']){
  const state=execFileSync('systemctl',['show',unit,'-p','ActiveState','--value'],{encoding:'utf8'}).trim();
  if(!['inactive','failed'].includes(state))throw new Error('Stop wallet services before identity rollback');
}
const path='/var/backups/blackchin/unified-dashboard-identity/credentials.json';
const stat=statSync(path);if(stat.uid!==0||(stat.mode&0o077)!==0||!stat.isFile())throw new Error('Restricted root credential backup required');
const backup=JSON.parse(readFileSync(path,'utf8'));
const source=new URL(parseEnv(readFileSync('/etc/blackchin-production/api.env','utf8')).DATABASE_URL);
const owner=new URL(process.env.REVIEW_SETUP_MIGRATOR_URL);
if(owner.pathname!=='/blackchin_mainnet_v2'||owner.hostname!==source.hostname||owner.searchParams.get('sslmode')!=='verify-full'||decodeURIComponent(owner.username)!=='blackchin_mainnet_migrator')throw new Error('Exact Mainnet v2 owner required');
const table=execFileSync('runuser',['-u','postgres','--','psql','-X','-A','-t','-v','ON_ERROR_STOP=1','-d','blackchin_authority_mainnet','-c',"SELECT to_regclass('public.dashboard_identity_users')"],{encoding:'utf8'}).trim();
const steps=table?JSON.parse(execFileSync('runuser',['-u','postgres','--','psql','-X','-A','-t','-v','ON_ERROR_STOP=1','-d','blackchin_authority_mainnet','-c',"SELECT coalesce(json_object_agg(id,totp_last_step),'{}'::json) FROM dashboard_identity_users"],{encoding:'utf8'})):{};
const db=new pg.Client({connectionString:owner.toString(),connectionTimeoutMillis:10000,statement_timeout:15000,lock_timeout:5000});
try{
 await db.connect();await db.query('BEGIN');await db.query('LOCK TABLE dashboard_users IN ACCESS EXCLUSIVE MODE');
 for(const user of backup.users)await db.query(`UPDATE dashboard_users SET password_hash=$2,totp_envelope=$3::jsonb,totp_last_step=$4 WHERE id=$1 AND password_hash='unified-identity-managed'`,[user.id,user.password_hash,user.totp_envelope,Math.max(Number(user.totp_last_step??-1),Number(steps[user.id]??-1))]);
 await db.query('UPDATE dashboard_sessions SET revoked_at=now() WHERE revoked_at IS NULL');
 await db.query('COMMIT');console.log('Original dashboard credentials restored; sessions remain revoked.');
}catch(error){await db.query('ROLLBACK').catch(()=>{});console.error('Credential rollback stopped:',error.code??'Inspect maintenance state');process.exitCode=1;}finally{await db.end();}
