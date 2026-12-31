import fs from 'node:fs/promises';
import pg from 'pg';
import {createWalwelApp} from '../../apps/walwel/server/app.mjs';
import {createWalwelAuth,fail} from '../../apps/walwel/server/auth.mjs';
import {createCipher,createEnvKeyProvider} from '../../src/infrastructure/security/hd-envelope.js';
import {createCoreClient} from '../../apps/walwel/server/core.mjs';
import {createExchangeChildren} from './children.mjs';
import {registerExchangeAdmin} from './admin.mjs';
import {registerManagementReports} from './management-reports.mjs';
const config=JSON.parse(await fs.readFile(process.env.MANAGEMENT_CONFIG||'/etc/blackchin-management/api.json','utf8'));
const customer=config.customer;
const uri=new URL(config.databaseUrl);
if(uri.hostname!=='127.0.0.1'||uri.pathname!=='/blackchin_management'||uri.username!=='management_auth')throw Error('Independent staff database required');
const authDb=new pg.Pool({connectionString:config.databaseUrl,max:3,statement_timeout:10000});
const db=new pg.Pool({connectionString:customer.databaseUrl,max:3,statement_timeout:10000});
for(const [pool,name] of [[authDb,'blackchin_management'],[db,'blackchin_exchange']]){
 const row=(await pool.query("SELECT current_database() AS name,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,has_schema_privilege(current_user,'public','CREATE') AS ddl FROM pg_roles WHERE rolname=current_user")).rows[0];
 if(row.name!==name||Object.entries(row).some(([key,value])=>key!=='name'&&value))throw Error('Restricted management runtime roles required');
}
for(const pool of [authDb,db])pool.on('error',()=>process.stderr.write('Management storage unavailable\n'));
const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:config.encryptionKey}));
const evidenceCipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:customer.encryptionKey}));
const auth=createWalwelAuth({db:authDb,cipher,pepper:config.recoveryPepper,allowPasswordLoginWithoutMfa:true});
const core=createCoreClient({baseUrl:'http://127.0.0.1:3000/api/v1/tenant',apiKey:customer.coreApiKey});
const identity=await core.request('GET','/identity');if(String(identity.tenantId)!==String(customer.coreTenantId))throw Error('Management core tenant mismatch');
const wallets=createExchangeChildren({db,auth,core,config:customer});
async function authorize(_db,user,write=false){
 const row=(await authDb.query('SELECT role FROM management_staff WHERE user_id=$1 AND active=true',[user.id])).rows[0];
 if(!row||!['administrator','support','auditor'].includes(row.role)||write&&row.role==='auditor')throw fail('Staff access required.','ADMIN_FORBIDDEN',403);
 return {...user,adminRole:row.role};
}
const app=createWalwelApp({db:authDb,auth,wallets:{},origin:config.origin,application:'management',signupEnabled:false,admin:context=>{
 registerExchangeAdmin({...context,db,wallets,cipher:evidenceCipher,customerRoutes:false,prefix:'/api/management/admin',authorize,staffAudit:true});
 registerManagementReports({...context,db,core,authorize,config:customer,staffDb:authDb});
}});
await app.listen({host:'127.0.0.1',port:3162});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{await app.close();await authDb.end();await db.end();process.exit(0)});
