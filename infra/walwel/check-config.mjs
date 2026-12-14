/** Root-only initial activation checks. Never print configuration values or secrets. */
import {readFile,lstat,writeFile,rename} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {createHash} from 'node:crypto';
import pg from 'pg';
const path='/etc/walwel/api.env',mode=process.argv[2]??'--inspect';
if(process.getuid?.()!==0||!['--inspect','--enable','--close'].includes(mode))throw new Error('Root activation operator required');
let db;
try{
  const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o777)!==0o600)throw new Error();
  const raw=await readFile(path,'utf8'),env=parseEnv(raw);
  const fields=['WALWEL_ORIGIN','WALWEL_DATABASE_URL','WALWEL_AUTH_ENCRYPTION_KEY','WALWEL_RECOVERY_PEPPER',
    'WALWEL_AUTHORITY_PROOF_KEY_FILE','WALWEL_CORE_URL','WALWEL_CORE_API_KEY','WALWEL_TENANT_ID','WALWEL_NETWORK',
    'WALWEL_EXECUTION_ENABLED','WALWEL_SIGNUP_ENABLED'];
  for(const field of fields)if(raw.split(/\r?\n/).filter(line=>line.startsWith(field+'=')).length!==1)throw new Error();
  if(env.WALWEL_ORIGIN!=='https://91.239.211.189:9443'||env.WALWEL_CORE_URL!=='http://127.0.0.1:3000/api/v1/tenant'||
     env.WALWEL_NETWORK!=='mainnet-beta'||env.WALWEL_AUTHORITY_PROOF_KEY_FILE!=='/etc/walwel/authority-proof.key')throw new Error();
  if(!/^[a-f0-9]{64}$/.test(env.WALWEL_AUTH_ENCRYPTION_KEY)||!/^[a-f0-9]{64}$/.test(env.WALWEL_RECOVERY_PEPPER)||
    env.WALWEL_AUTH_ENCRYPTION_KEY===env.WALWEL_RECOVERY_PEPPER)throw new Error();
  const proofStat=await lstat(env.WALWEL_AUTHORITY_PROOF_KEY_FILE);
  const proof=(await readFile(env.WALWEL_AUTHORITY_PROOF_KEY_FILE,'utf8')).trim();
  if(!proofStat.isFile()||proofStat.isSymbolicLink()||(proofStat.mode&0o777)!==0o600||!/^[a-f0-9]{64}$/.test(proof)||
    [env.WALWEL_AUTH_ENCRYPTION_KEY,env.WALWEL_RECOVERY_PEPPER].includes(proof))throw new Error();
  const target=new URL(env.WALWEL_DATABASE_URL);
  if(target.hostname!=='127.0.0.1'||target.pathname!=='/walwel'||decodeURIComponent(target.username)!=='walwel_runtime')throw new Error();
  db=new pg.Client({connectionString:env.WALWEL_DATABASE_URL,connectionTimeoutMillis:8000});await db.connect();
  const state=(await db.query(`SELECT current_user AS role,current_database() AS database,r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolbypassrls,
    has_database_privilege(current_user,current_database(),'CREATE') AS database_ddl,
    has_schema_privilege(current_user,'public','CREATE') AS schema_ddl,
    has_table_privilege(current_user,'walwel_schema_migrations','UPDATE') AS migration_write
    FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
  if(state?.role!=='walwel_runtime'||state.database!=='walwel'||Object.entries(state).some(([key,value])=>!['role','database'].includes(key)&&value))throw new Error();
  const schema=await readFile(new URL('../../apps/walwel/server/schema.sql',import.meta.url),'utf8');
  if((await db.query('SELECT checksum FROM walwel_schema_migrations WHERE version=1')).rows[0]?.checksum!==createHash('sha256').update(schema).digest('hex'))throw new Error();
  const configured=/^[2-9]\d*$|^1\d+$/.test(env.WALWEL_TENANT_ID)&&!env.WALWEL_CORE_API_KEY.startsWith('REPLACE_');
  if(mode==='--enable'){
    if(!configured)throw new Error();
    const response=await fetch(env.WALWEL_CORE_URL+'/identity',{headers:{'X-API-Key':env.WALWEL_CORE_API_KEY},redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error();const identity=await response.json();
    if(identity.tenantId!==env.WALWEL_TENANT_ID||identity.purpose!=='walwel'||identity.network!=='mainnet-beta'||identity.remoteCustody!==true)throw new Error();
  }
  if(mode!=='--inspect'){
    const enabled=mode==='--enable'?'true':'false';
    const updated=raw.split(/\r?\n/).map(line=>/^(WALWEL_EXECUTION_ENABLED|WALWEL_SIGNUP_ENABLED)=/.test(line)?line.split('=')[0]+'='+enabled:line).join('\n');
    const temporary=path+'.activation-'+process.pid;
    await writeFile(temporary,updated,{mode:0o600,flag:'wx'});await rename(temporary,path);
  }
  console.log(JSON.stringify({configuration:'verified',database:'walwel',runtimeRole:'walwel_runtime',schemaVersion:1,
    tenantConfigured:configured,tenantId:configured?env.WALWEL_TENANT_ID:null,activation:mode}));
}catch{console.error('Walwel configuration check failed. Verify the protected config, local DB role and schema; no secrets printed.');process.exitCode=1;}
finally{await db?.end();}
