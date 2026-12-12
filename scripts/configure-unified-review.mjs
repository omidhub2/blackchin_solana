// Root-only maintenance operation. No credential material is printed.
import {readFile,open,rename,mkdir,chown,chmod,lstat} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {randomBytes,pbkdf2Sync,createHmac,createHash} from 'node:crypto';
import {parseEnv} from 'node:util';
import pg from 'pg';
import {loadMigrationFiles,createMigrationPlan} from './migrate.js';
import {createCipher,createEnvKeyProvider} from '../src/infrastructure/security/hd-envelope.js';
const root='/etc/blackchin-authority-review';
const backupRoot='/var/backups/blackchin/unified-dashboard-identity';
async function exists(path){try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function writePrivate(path,text,uid=0,gid=0,mode=0o600){
  const file=await open(path,'wx',mode);
  try{await file.writeFile(text+'\n');await file.sync();await file.chown(uid,gid);await file.chmod(mode);}finally{await file.close();}
}
export function reencryptIdentityUsers(users,oldCipher,newCipher){
  return users.filter(user=>user.totp_envelope).map(user=>{
    const envelope=user.totp_envelope;
    const seed=oldCipher.decrypt(envelope.ciphertext,envelope.iv,envelope.authTag,{aad:`dashboard_users:${user.id}:totp:v1`,keyVersion:envelope.keyVersion});
    return {...user,id:String(user.id),totp_envelope:newCipher.encrypt(seed,{aad:`dashboard_identity:${user.id}:totp:v1`})};
  });
}
async function setup({checkOnly=false}={}){
  if(process.getuid?.()!==0||!import.meta.dirname.startsWith('/opt/blackchin-production/releases/'))throw new Error('Verified root-owned release required');
  if(!checkOnly)for(const unit of ['blackchin-api','blackchin-web','blackchin-authority','blackchin-signer','blackchin-authority-review','blackchin-dashboard-authority-review']){
    const state=execFileSync('systemctl',['show',unit,'-p','ActiveState','--value'],{encoding:'utf8'}).trim();
    if(!['inactive','failed'].includes(state))throw new Error('Stop all wallet services before identity migration');
  }
  const filename=root+'/dashboard-database.json';
  for(const path of [filename,filename+'.pending','/etc/blackchin-production/unified-review.env',backupRoot+'/credentials.json'])if(await exists(path))throw new Error('Existing migration state: inspect and recover; never replace private keys');
  const current=parseEnv(await readFile('/etc/blackchin-production/api.env','utf8'));
  const source=new URL(current.DATABASE_URL),owner=new URL(process.env.REVIEW_SETUP_MIGRATOR_URL);
  if(owner.pathname!=='/blackchin_mainnet_v2'||owner.hostname!==source.hostname||owner.hostname.includes('-pooler')||owner.searchParams.get('sslmode')!=='verify-full'||decodeURIComponent(owner.username)!=='blackchin_mainnet_migrator')throw new Error('Direct mainnet_v2 migrator connection required');
  const email=process.env.REVIEW_SETUP_SECOND_EMAIL?.trim().toLowerCase();
  if(!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email??''))throw new Error('Valid existing administrator email required');
  const oldCipher=createCipher(createEnvKeyProvider(current));
  const privateKeys={ENCRYPTION_KEY:randomBytes(32).toString('hex')};
  const newCipher=createCipher(createEnvKeyProvider(privateKeys));
  const uid=Number(execFileSync('id',['-u','blackchin-authority-review'],{encoding:'utf8'}).trim());
  const gid=Number(execFileSync('id',['-g','blackchin-authority-review'],{encoding:'utf8'}).trim());
  const apiGid=Number(execFileSync('id',['-g','blackchin'],{encoding:'utf8'}).trim());
  const db=new pg.Client({connectionString:owner.toString(),connectionTimeoutMillis:10000,statement_timeout:15000,lock_timeout:5000});
  try{
    await db.connect();
    const users=(await db.query('SELECT id::text,email,display_name,role,status,password_hash,totp_envelope,totp_last_step FROM dashboard_users ORDER BY id')).rows;
    if(users.some(user=>user.status==='active'&&(!user.totp_envelope||!user.password_hash.startsWith('scrypt$'))))throw new Error('Every active dashboard user must have an existing password and MFA enrollment');
    const second=users.find(user=>user.email===email&&user.role==='admin'&&user.status==='active');
    if(!second||users.filter(user=>user.status==='active'&&user.role==='admin').length<2)throw new Error('Two existing active administrators are required');
    const privateUsers=reencryptIdentityUsers(users,oldCipher,newCipher);
    if(checkOnly){
      const target=(await db.query('SELECT current_user AS role,current_database() AS database')).rows[0];
      if(target.role!=='blackchin_mainnet_migrator'||target.database!=='blackchin_mainnet_v2')throw new Error('Migrator identity mismatch');
      createMigrationPlan(await loadMigrationFiles(),(await db.query('SELECT version,filename,checksum FROM schema_migrations')).rows);
      const initialized=(await db.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='blackchin_dashboard_review_reader'")).rows[0];
      if(initialized?.rolcanlogin)throw new Error('Existing private identity role requires inspection');
      console.log('Migrator target, credentials, existing administrator MFA and migration checksums verified. Services unchanged.');
      return;
    }
    await mkdir(root,{recursive:true,mode:0o700});await chown(root,uid,gid);await chmod(root,0o700);
    execFileSync('/usr/bin/node',['scripts/migrate.js','up'],{stdio:'inherit',env:{...process.env,DATABASE_URL:owner.toString()}});
    const role=(await db.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='blackchin_dashboard_review_reader'")).rows[0];
    if(!role||role.rolcanlogin)throw new Error('Identity service role must be uninitialized');
    const password=randomBytes(32).toString('hex'),salt=randomBytes(16),iterations=4096;
    const salted=pbkdf2Sync(password,salt,iterations,32,'sha256');
    const clientKey=createHmac('sha256',salted).update('Client Key').digest();
    const verifier=`SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${createHash('sha256').update(clientKey).digest('base64')}:${createHmac('sha256',salted).update('Server Key').digest('base64')}`;
    salted.fill(0);clientKey.fill(0);
    const reader=new URL(owner);reader.username='blackchin_dashboard_review_reader';reader.password=password;
    const bridge=randomBytes(32).toString('hex');
    const privateFiles={
      [filename]:JSON.stringify({connectionString:reader.toString()}),
      [root+'/dashboard-mfa-keys.json']:JSON.stringify(privateKeys),
      [root+'/session-read.token']:bridge,
      [root+'/review.env']:[
        'AUTHORITY_REVIEW_DATABASE_CONFIG_FILE='+root+'/database.json',
        'AUTHORITY_DASHBOARD_DATABASE_CONFIG_FILE='+filename,
        'AUTHORITY_DASHBOARD_MFA_KEYS_FILE='+root+'/dashboard-mfa-keys.json',
        'AUTHORITY_DASHBOARD_SESSION_TOKEN_FILE='+root+'/session-read.token',
        'AUTHORITY_REVIEW_ORIGIN=https://91.239.211.189',
        'DASHBOARD_SECOND_APPROVER_EMAIL='+email,''
      ].join('\n')
    };
    for(const path of [...Object.keys(privateFiles),'/etc/blackchin-production/session-read.token'])if(await exists(path)||await exists(path+'.pending'))throw new Error('Private configuration already exists');
    // Root-owned backup includes original envelopes, never plaintext seeds or migrator URLs.
    await mkdir(backupRoot,{recursive:true,mode:0o700});await chown(backupRoot,0,0);await chmod(backupRoot,0o700);
    await writePrivate(backupRoot+'/credentials.json',JSON.stringify({createdAt:new Date(),users}));
    for(const [path,text]of Object.entries(privateFiles))await writePrivate(path+'.pending',text,uid,gid);
    execFileSync('runuser',['-u','postgres','--','/usr/bin/node',import.meta.dirname+'/import-dashboard-identities.mjs'],{input:JSON.stringify(privateUsers),stdio:['pipe','inherit','inherit']});
    await db.query('BEGIN');
    await db.query('LOCK TABLE dashboard_users IN ACCESS EXCLUSIVE MODE');
    const live=(await db.query('SELECT id::text,password_hash,totp_envelope,totp_last_step FROM dashboard_users ORDER BY id')).rows;
    if(JSON.stringify(live)!==JSON.stringify(users.map(({id,password_hash,totp_envelope,totp_last_step})=>({id,password_hash,totp_envelope,totp_last_step}))))throw new Error('Dashboard identity changed during migration');
    await db.query(`ALTER ROLE blackchin_dashboard_review_reader LOGIN PASSWORD '${verifier}'`);
    await db.query('GRANT CONNECT ON DATABASE blackchin_mainnet_v2 TO blackchin_dashboard_review_reader');
    // Remove all API-readable password hashes and decryptable MFA envelopes.
    await db.query(`UPDATE dashboard_users SET password_hash='unified-identity-managed',totp_envelope='{"provider":"unified-identity"}'::jsonb`);
    await db.query('UPDATE dashboard_sessions SET revoked_at=now() WHERE revoked_at IS NULL');
    await db.query('COMMIT');
    for(const path of Object.keys(privateFiles))await rename(path+'.pending',path);
    await writePrivate('/etc/blackchin-production/session-read.token',bridge,0,apiGid,0o640);
    await writePrivate('/etc/blackchin-production/unified-review.env',[
      'DASHBOARD_AUTH_MODE=unified','DASHBOARD_SECOND_APPROVER_EMAIL='+email,
      'DASHBOARD_IDENTITY_URL=http://127.0.0.1:3002',
      'DASHBOARD_IDENTITY_READ_TOKEN_FILE=/etc/blackchin-production/session-read.token',''
    ].join('\n'),0,apiGid,0o640);
    console.log('Existing dashboard passwords and Authenticator enrollments migrated to private identity storage. Sign in again after activation. No service started.');
  }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}finally{await db.end();}
}
if(process.argv[1]&&import.meta.filename===process.argv[1])setup({checkOnly:process.argv.includes('--check-only')}).catch(error=>{console.error('Unified review setup stopped:',error.code??error.message);process.exitCode=1;});
