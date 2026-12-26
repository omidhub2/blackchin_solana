import {readFileSync,statSync} from 'node:fs';
import pg from 'pg';
import {createCipher,createEnvKeyProvider} from '../src/infrastructure/security/hd-envelope.js';
import {createDashboardReviewIdentity} from '../src/infrastructure/security/dashboard-review-identity.js';
import {createUnifiedAuthorityReviewServer} from '../src/infrastructure/security/unified-authority-review-server.js';
function config(name){const path=process.env[name],stat=statSync(path);if(!stat.isFile()||(stat.mode&0o077)!==0||stat.size>65536)throw new Error('Private review configuration required');return JSON.parse(readFileSync(path,'utf8'));}
const local=config('AUTHORITY_REVIEW_DATABASE_CONFIG_FILE');
if(typeof local.host!=='string'||!local.host.startsWith('/'))throw new Error('Local peer Authority database required');
const db=new pg.Pool({...local,max:4,connectionTimeoutMillis:5000});
const connection=config('AUTHORITY_DASHBOARD_DATABASE_CONFIG_FILE');
let url;try{url=new URL(connection.connectionString);}catch{throw new Error('Invalid dashboard identity database configuration');}
if(url.searchParams.get('sslmode')!=='verify-full'||decodeURIComponent(url.username)!=='blackchin_dashboard_review_reader')throw new Error('Dedicated read-only identity role with verified TLS required');
const identityDb=new pg.Pool({connectionString:connection.connectionString,max:3,connectionTimeoutMillis:5000,statement_timeout:5000});
for(const pool of [db,identityDb])pool.on('error',()=>console.error('Review database unavailable'));
const privilege=(await identityDb.query(`SELECT current_user AS name,r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolbypassrls,
  has_table_privilege(current_user,'dashboard_users','INSERT,UPDATE,DELETE') AS user_write,
  has_table_privilege(current_user,'dashboard_sessions','INSERT,UPDATE,DELETE') AS session_write,
  has_table_privilege(current_user,'dashboard_users','SELECT') AS unrestricted_user_read
  FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
if(privilege?.name!=='blackchin_dashboard_review_reader'||Object.entries(privilege).some(([key,value])=>key!=='name'&&value))throw new Error('Identity database role is overprivileged');
await identityDb.query('SELECT user_id FROM dashboard_authority_users LIMIT 0');
await db.query('SELECT id FROM dashboard_identity_users LIMIT 0');
const cipher=createCipher(createEnvKeyProvider(config('AUTHORITY_DASHBOARD_MFA_KEYS_FILE')));
const identity=createDashboardReviewIdentity({identityDb,authorityDb:db,cipher,secondApproverEmail:process.env.DASHBOARD_SECOND_APPROVER_EMAIL});
const tokenPath=process.env.AUTHORITY_DASHBOARD_SESSION_TOKEN_FILE,tokenStat=statSync(tokenPath);
if(!tokenStat.isFile()||(tokenStat.mode&0o077)!==0||tokenStat.size>512)throw new Error('Private session bridge token required');
const readToken=readFileSync(tokenPath,'utf8').trim();
await identity.health();
let evmReview=null,registerEvmReview=null;
if(process.env.EVM_REVIEW_CONFIG_FILE){
  try{
    const module=await import('../services/evm/review.mjs');
    evmReview=await module.loadEvmReview(process.env.EVM_REVIEW_CONFIG_FILE);
    registerEvmReview=(app,options)=>module.registerEvmReviewRoutes(app,{...options,services:evmReview.services});
  }catch{console.error('Optional EVM review unavailable; Solana review preserved');}
}
let tronReview=null;
if(process.env.TRON_REVIEW_CONFIG_FILE){
  try{
    const module=await import('../services/tron/review.mjs');
    tronReview=await module.loadTronReview(process.env.TRON_REVIEW_CONFIG_FILE);
    const previous=registerEvmReview;
    registerEvmReview=(app,options)=>{previous?.(app,options);module.registerTronReviewRoutes(app,{...options,services:tronReview.services});};
  }catch{console.error('Optional TRON review unavailable; existing review preserved');}
}
let tonReview=null;
if(process.env.TON_REVIEW_CONFIG_FILE){
  try{
    const module=await import('../services/ton/review.mjs');
    tonReview=await module.loadTonReview(process.env.TON_REVIEW_CONFIG_FILE);
    const previous=registerEvmReview;
    registerEvmReview=(app,options)=>{previous?.(app,options);module.registerTonReviewRoutes(app,{...options,services:tonReview.services});};
  }catch{console.error('Optional TON review unavailable; existing review preserved');}
}
const app=createUnifiedAuthorityReviewServer({db,identity,origin:process.env.AUTHORITY_REVIEW_ORIGIN,readToken,registerEvmReview});
await app.listen({host:'127.0.0.1',port:3002});
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await app.close();await evmReview?.close();await tronReview?.close();await tonReview?.close();await identityDb.end();await db.end();process.exit(0);});
