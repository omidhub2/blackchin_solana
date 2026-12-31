// Root provisioning via private stdin. Never imports customer passwords or MFA.
import pg from 'pg';
import {randomUUID,randomBytes} from 'node:crypto';
import {hashPassword} from '../../src/core/dashboard/dashboard-auth.service.js';
let body='';for await(const chunk of process.stdin)body+=chunk;
const input=JSON.parse(body);
if(typeof input.email!=='string'||typeof input.password!=='string')throw Error('Invalid private enrollment input');
const db=new pg.Pool({host:'/var/run/postgresql',database:'blackchin_management',user:'postgres'});
try{
 if((await db.query('SELECT id FROM walwel_users WHERE email=$1',[input.email])).rowCount)throw Error('Staff account already exists; password preserved');
 const password=await hashPassword(input.password),id=randomUUID();
 await db.query('BEGIN');
 await db.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,$2,'Management administrator',$3,$4,'pending_mfa')",[id,input.email,password,randomBytes(32).toString('hex')]);
 await db.query("INSERT INTO management_staff(user_id,role) VALUES($1,'administrator')",[id]);
 await db.query('COMMIT');console.log('Independent staff identity enrolled. Enroll its own Authenticator after first login.');
}catch{await db.query('ROLLBACK');process.exitCode=1;process.stderr.write('Staff enrollment failed; no private input printed.\n')}finally{await db.end()}
