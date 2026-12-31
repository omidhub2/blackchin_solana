// Root provisioning via private stdin. Never imports customer passwords or MFA.
import pg from 'pg';
import {randomUUID,randomBytes} from 'node:crypto';
import {hashPassword} from '../../src/core/dashboard/dashboard-auth.service.js';
const db=new pg.Pool({host:'/var/run/postgresql',database:'blackchin_management',user:'postgres'});
let client,phase='connection',transaction=false;
try{
 client=await db.connect();
 if(process.argv.includes('--check')){
  phase='schema_check';await client.query('SELECT user_id FROM management_staff LIMIT 0');await client.query('SELECT id,password_hash,status FROM walwel_users LIMIT 0');
  console.log('Independent staff enrollment connection/schema ready. No account changed.');
 }else{
  phase='input';let body='';for await(const chunk of process.stdin)body+=chunk;
  const input=JSON.parse(body);
  if(typeof input.email!=='string'||typeof input.password!=='string')throw Object.assign(Error(),{code:'INVALID_INPUT'});
  phase='lookup';if((await client.query('SELECT id FROM walwel_users WHERE email=$1',[input.email])).rowCount)throw Object.assign(Error(),{code:'STAFF_ALREADY_EXISTS'});
  phase='password_hash';const password=await hashPassword(input.password),id=randomUUID();
  phase='begin';await client.query('BEGIN');transaction=true;
  phase='insert_identity';await client.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Management administrator',$3,$4,'pending_mfa')",[id,input.email,password,randomBytes(32).toString('hex')]);
  phase='insert_role';await client.query("INSERT INTO management_staff(user_id,role) VALUES($1,'administrator')",[id]);
  phase='commit';await client.query('COMMIT');transaction=false;
  console.log('Independent staff identity enrolled. Enroll its own Authenticator after first login.');
 }
}catch(error){
 if(transaction)try{await client.query('ROLLBACK')}catch{}
 process.exitCode=1;process.stderr.write(JSON.stringify({enrollmentPhase:phase,errorCode:/^[A-Z0-9_]{2,64}$/.test(error.code??'')?error.code:'ENROLLMENT_FAILED'})+'\n');
}finally{client?.release();await db.end()}
