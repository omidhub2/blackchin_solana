// Private stdin from the root installer. No API key, prefix or digest is logged.
import pg from 'pg';
import {authenticateApiCredential} from '../../src/infrastructure/database/tenant.repository.js';
import {recordOperationalEventSafe} from '../../src/infrastructure/database/operational-event.repository.js';
let text='';for await(const chunk of process.stdin)text+=chunk;
const input=JSON.parse(text);
if(!/^[A-Za-z0-9_]+$/.test(input.database)||!/^\d+$/.test(input.tenantId)||typeof input.apiKey!=='string')throw Error('Invalid protected credential input');
const db=new pg.Pool({host:'/var/run/postgresql',database:input.database,user:'postgres',max:1});
try{
 const identity=await authenticateApiCredential(db,input.apiKey);
 if(!identity||identity.tenant.id!==input.tenantId||!identity.credential.scopes.includes('wallets:write'))throw Error('Exchange credential identity mismatch');
 const required='addresses:write';
 if(!identity.credential.scopes.includes(required)){
  await db.query("UPDATE tenant_api_credentials SET scopes=ARRAY(SELECT DISTINCT unnest(scopes||ARRAY[$3]::text[]) ORDER BY 1) WHERE id=$1 AND tenant_id=$2 AND status='active'",[identity.credential.id,input.tenantId,required]);
  await recordOperationalEventSafe(db,{eventType:'tenant.credential.scope.updated',tenantId:input.tenantId,payload:{application:'exchange',credentialId:identity.credential.id,addedScope:required,source:'root-deployment'}});
 }
 const verified=await authenticateApiCredential(db,input.apiKey);
 if(!verified||verified.tenant.id!==input.tenantId||!verified.credential.scopes.includes(required))throw Error('Address scope was not verified');
 process.stdout.write(JSON.stringify({tenantId:input.tenantId,solanaChildScope:true,noKeyChanged:true,noWithdrawalPermissionAdded:true}));
}catch{process.stderr.write('Exchange address permission verification failed. No credential printed.\n');process.exitCode=1}finally{await db.end()}
