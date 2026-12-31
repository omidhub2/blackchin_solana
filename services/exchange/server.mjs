import {createExchangeSupport} from './support.mjs';
import {registerExchangeAdmin} from './admin.mjs';
import fs from 'node:fs/promises';
import pg from 'pg';
import {createWalwelAuth,fail} from '../../apps/walwel/server/auth.mjs';
import {createWalwelApp} from '../../apps/walwel/server/app.mjs';
import {createExchangeChildren} from './children.mjs';
import {createCoreClient} from '../../apps/walwel/server/core.mjs';
import {createCipher,createEnvKeyProvider} from '../../src/infrastructure/security/hd-envelope.js';

const config=JSON.parse(await fs.readFile(process.env.EXCHANGE_CONFIG||'/etc/blackchin-exchange/api.json','utf8'));
const url=new URL(config.databaseUrl);
if(url.hostname!=='127.0.0.1'||url.pathname!=='/blackchin_exchange'||url.username!=='exchange_api')throw Error('Independent Exchange database required');
const db=new pg.Pool({connectionString:config.databaseUrl,max:4,connectionTimeoutMillis:7000,statement_timeout:10000});
db.on('error',()=>process.stderr.write('Exchange database connection unavailable\n'));
const privileges=(await db.query(`SELECT current_database() AS name,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolbypassrls,has_schema_privilege(current_user,'public','CREATE') AS can_ddl FROM pg_roles r WHERE rolname=current_user`)).rows[0];
if(privileges.name!=='blackchin_exchange'||Object.entries(privileges).some(([key,value])=>key!=='name'&&value))throw Error('Independent restricted Exchange role required');
const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:config.encryptionKey}));
const auth=createWalwelAuth({db,cipher,allowPasswordLoginWithoutMfa:true,pepper:config.recoveryPepper});
let coreConnected=false;
let core={request:async()=>{throw fail('Exchange core connection is not configured.','EXCHANGE_CORE_NOT_CONFIGURED',503)}};
if(config.coreApiKey){
 core=createCoreClient({baseUrl:'http://127.0.0.1:3000/api/v1/tenant',apiKey:config.coreApiKey});
 const identity=await core.request('GET','/identity');
 if(String(identity.tenantId)!==String(config.coreTenantId))throw Error('Exchange core tenant identity mismatch');
 coreConnected=true;
}
const wallets=createExchangeChildren({db,auth,core,config});
const supportReady=!!(await db.query("SELECT to_regclass('public.exchange_support_tickets') AS name")).rows[0].name;
const support=supportReady?createExchangeSupport({db}):null;
const adminReady=!!(await db.query("SELECT to_regclass('public.exchange_admins') AS name")).rows[0].name;
const app=createWalwelApp({db,auth,wallets,origin:config.origin,signupEnabled:true,application:'exchange',support,admin:adminReady?context=>registerExchangeAdmin({...context,db,wallets,cipher,adminRoutes:false}):null});
app.get('/api/exchange/readiness',async()=>({accountsReady:true,supportReady,automaticDepositAddress:true,unenrolledPasswordLogin:true,coreConnected,childCreationEnabled:coreConnected&&Object.keys(config.roots??{}).length>0,configuredNetworks:Object.keys(config.roots??{}),withdrawalsEnabled:false,ordersEnabled:false}));
await app.listen({host:'127.0.0.1',port:3152});
console.log('Independent Exchange account API ready. No wallet data imported or payment submitted.');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{await app.close();await db.end();process.exit(0)});
