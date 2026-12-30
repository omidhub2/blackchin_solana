import {createExchangeSupport} from '../services/exchange/support.mjs';
import fs from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {createWalwelAuth,fail} from '../apps/walwel/server/auth.mjs';
import {createWalwelApp} from '../apps/walwel/server/app.mjs';
import {createCipher,createEnvKeyProvider} from '../src/infrastructure/security/hd-envelope.js';

// Local account development only. This process never connects to a signer or Mainnet.
const dir=new URL('../build/exchange-local/',import.meta.url);
const postgres=Object.fromEntries((await fs.readFile(new URL('postgres.env',dir),'utf8')).trim().split('\n').map(line=>line.split('=')));
let config;
try{config=JSON.parse(await fs.readFile(new URL('auth.json',dir),'utf8'))}
catch(e){if(e.code!=='ENOENT')throw e;config={key:randomBytes(32).toString('hex'),pepper:randomBytes(32).toString('hex'),password:randomBytes(32).toString('hex')};await fs.writeFile(new URL('auth.json',dir),JSON.stringify(config),{flag:'wx',mode:0o600})}
const owner=new pg.Pool({host:'127.0.0.1',port:5434,database:'walwel_exchange_local',user:'postgres',password:postgres.POSTGRES_PASSWORD});
try{
 const exists=(await owner.query("SELECT to_regclass('public.walwel_users') AS name")).rows[0].name;
 if(!exists){await owner.query('BEGIN');try{await owner.query(await fs.readFile(new URL('../apps/walwel/server/schema.sql',import.meta.url),'utf8'));await owner.query('COMMIT')}catch(e){await owner.query('ROLLBACK');throw e}}
 if(!(await owner.query("SELECT to_regclass('public.exchange_child_requests') AS name")).rows[0].name)await owner.query(await fs.readFile(new URL('../services/exchange/children.sql',import.meta.url),'utf8'));
 if(!(await owner.query("SELECT to_regclass('public.exchange_support_tickets') AS name")).rows[0].name)await owner.query(await fs.readFile(new URL('../services/exchange/support.sql',import.meta.url),'utf8'));
 const role=(await owner.query("SELECT 1 FROM pg_roles WHERE rolname='walwel_exchange_runtime'")).rowCount;
 if(!role)await owner.query(`CREATE ROLE walwel_exchange_runtime LOGIN PASSWORD '${config.password}'`);
 await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
 await owner.query('GRANT USAGE ON SCHEMA public TO walwel_exchange_runtime');
 await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON walwel_users,walwel_sessions,walwel_rate_limits,walwel_audit,exchange_child_requests,exchange_child_accounts TO walwel_exchange_runtime');
 await owner.query('GRANT SELECT,INSERT,UPDATE ON exchange_support_tickets TO walwel_exchange_runtime; GRANT SELECT,INSERT ON exchange_support_messages TO walwel_exchange_runtime');
 await owner.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO walwel_exchange_runtime');
}finally{await owner.end()}
const db=new pg.Pool({host:'127.0.0.1',port:5434,database:'walwel_exchange_local',user:'walwel_exchange_runtime',password:config.password,max:5});
const cipher=createCipher(createEnvKeyProvider({ENCRYPTION_KEY:config.key}));
const auth=createWalwelAuth({db,cipher,allowPasswordLoginWithoutMfa:true,pepper:config.pepper});
const unavailable=()=>{throw fail('Custody is not connected to this local account service.','LOCAL_CUSTODY_UNAVAILABLE',503)};
const wallets=new Proxy({},{get:()=>unavailable});
const apps=[];
for(const [port,origin] of [[3152,'http://localhost:3200'],[3154,'http://localhost:3110']]){
 const app=createWalwelApp({db,auth,wallets,origin,development:true,signupEnabled:true,application:"exchange",support:createExchangeSupport({db})});
 await app.listen({host:'127.0.0.1',port});apps.push(app);
}
console.log('Local PostgreSQL accounts active. Landing and Exchange share accounts, sessions and MFA. Custody is disconnected.');
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await Promise.all(apps.map(app=>app.close()));await db.end();process.exit(0)});
