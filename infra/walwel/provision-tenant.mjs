// Run as root on the existing VPS. No keys or connection strings are printed.
import {readFile,open,rename,lstat} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {fileURLToPath} from 'node:url';
const release=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const configPath='/etc/walwel/api.env',pending='/etc/walwel/.api.env.tenant-pending';
if(process.getuid?.()!==0)throw new Error('Run with sudo');
const {default:pg}=await import(release+'/node_modules/pg/lib/index.js');
const {createTenant,updateTenantStatus,issueApiCredential}=await import(release+'/src/infrastructure/database/tenant.repository.js');
const {createTenantWithdrawalPolicyService}=await import(release+'/src/core/withdrawals/tenant-withdrawal-policy.service.js');
const original=await readFile(configPath,'utf8'),walwel=parseEnv(original);
const permissions=await lstat(configPath);
if(permissions.isSymbolicLink()||permissions.uid!==0||(permissions.mode&0o777)!==0o600)throw new Error('Private root-owned configuration required');
if(!walwel.WALWEL_TENANT_ID?.startsWith('REPLACE_')||!walwel.WALWEL_CORE_API_KEY?.startsWith('REPLACE_'))throw new Error('Tenant configuration already set; do not replace it');
try{await lstat(pending);throw new Error('Pending configuration exists; inspect the previous attempt');}catch(error){if(error.code!=='ENOENT')throw error;}
const core=parseEnv(await readFile('/etc/blackchin-production/api.env','utf8'));
if(core.SOLANA_NETWORK!=='mainnet-beta')throw new Error('Mainnet core required');
const db=new pg.Client({connectionString:core.DATABASE_URL,connectionTimeoutMillis:10000});
let committed=false;
try{
  await db.connect();await db.query('BEGIN');
  await db.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'");
  await db.query("SELECT pg_advisory_xact_lock(hashtext('walwel-tenant-bootstrap-v1'))");
  const target=(await db.query('SELECT current_database() AS database,current_user AS role')).rows[0];
  if(target.database!=='blackchin_mainnet_v2'||target.role!=='blackchin_mainnet_control')throw new Error('Unexpected core database identity');
  const existing=await db.query("SELECT id FROM tenants WHERE tenant_code='walwel-mainnet' OR metadata->>'application'='walwel'");
  if(existing.rowCount)throw new Error('Walwel tenant already exists; inspect instead of creating another credential');
  const tenant=await createTenant(db,{tenantCode:'walwel-mainnet',displayName:'Walwel',metadata:{application:'walwel'}});
  await updateTenantStatus(db,tenant.id,'active');
  const issued=await issueApiCredential(db,tenant.id,{scopes:['wallets:read','wallets:write','addresses:write','hot-wallets:manage','withdrawals:read','withdrawals:estimate','withdrawals:approve','withdrawals:submit','transactions:read']});
  const executor={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
  const policy=await createTenantWithdrawalPolicyService({db:executor}).configurePolicy({tenantId:tenant.id,enabled:true,maxSingleLamports:'1000000000',maxDailyLamports:'3000000000',maxWeeklyLamports:'5000000000',maxDailyCount:50,maxWeeklyCount:200,updatedBy:'walwel-bootstrap'});
  if(policy.emergencyFrozen!==true)throw new Error('New policy must remain frozen');
  const changes={WALWEL_TENANT_ID:tenant.id,WALWEL_CORE_API_KEY:issued.apiKey,WALWEL_EXECUTION_ENABLED:'false',WALWEL_SIGNUP_ENABLED:'false'};
  const text=original.split(/\r?\n/).map(line=>{const key=line.split('=',1)[0];return Object.hasOwn(changes,key)?key+'='+changes[key]:line;}).join('\n');
  const file=await open(pending,'wx',0o600);
  try{await file.writeFile(text);await file.sync();}finally{await file.close();}
  await db.query('COMMIT');committed=true;
  await rename(pending,configPath);
  console.log(JSON.stringify({tenantId:tenant.id,credentialId:issued.credential.id,policyFrozen:true,configurationSaved:true,executionEnabled:false},null,2));
}catch(error){
  if(!committed)await db.query('ROLLBACK').catch(()=>{});
  console.error(JSON.stringify({provisioning:'FAILED',code:error.code??'SETUP_REQUIRES_INSPECTION',databaseCommitConfirmed:committed}));
  process.exitCode=1;
}finally{await db.end();}
