import fs from 'node:fs/promises';
import pg from 'pg';
import {issueApiCredential} from '../../src/infrastructure/database/tenant.repository.js';
import {recordOperationalEventSafe} from '../../src/infrastructure/database/operational-event.repository.js';
let text='';for await(const chunk of process.stdin)text+=chunk;const input=JSON.parse(text);
const db=new pg.Pool({host:'/var/run/postgresql',database:input.database,user:'postgres',max:1});
try{
 const tenant=(await db.query("SELECT id,status FROM tenants WHERE id=$1",[input.tenantId])).rows[0];
 if(!tenant||tenant.status!=='active')throw Error('Configured wallet tenant is not active');
 const credential=await issueApiCredential(db,String(tenant.id),{scopes:['wallets:read','wallets:write','addresses:write','transactions:read','deposits:read']});
 await recordOperationalEventSafe(db,{eventType:'tenant.credential.issued',tenantId:String(tenant.id),payload:{application:'exchange',credentialId:credential.credential.id,source:'root-deployment',scopes:credential.credential.scopes}});
 const roots=(await db.query("SELECT h.id,h.label FROM hd_wallets h WHERE tenant_id=$1 AND status='active' AND next_account_index>0 AND NOT EXISTS(SELECT 1 FROM wallet_accounts a WHERE a.hd_wallet_id=h.id AND a.wallet_type='hot') ORDER BY h.id",[tenant.id])).rows;
 // Stdout is a private pipe to the root installer, never a deployment log.
 process.stdout.write(JSON.stringify({apiKey:credential.apiKey,tenantId:String(tenant.id),solanaRoots:roots.map(r=>({id:String(r.id),label:r.label}))}));
}finally{await db.end()}
