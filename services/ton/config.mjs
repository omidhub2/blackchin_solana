import {readFileSync,lstatSync} from 'node:fs';
import pg from 'pg';
import {TON,fail} from './domain.mjs';
import {createTonRpc} from './rpc.mjs';
export function secret(path){const stat=lstatSync(path);if(!stat.isFile()||stat.size>65536||process.platform!=='win32'&&(stat.mode&0o007))throw fail('TON_PROTECTED_FILE_REQUIRED');return readFileSync(path,'utf8').trim();}
export const protectedJson=path=>JSON.parse(secret(path));
export function loadConfig(path=process.env.TON_CONFIG_FILE){const config=protectedJson(path);if(config.networkId!==TON.id||config.chainId!==TON.chainId||typeof config.zerostateRootHash!=='string')throw fail('TON_CONFIGURATION_IDENTITY_INVALID');return config;}
export function pool(connection,kind){const database='blackchin_ton_mainnet'+(kind==='business'?'':'_'+kind),role='ton_mainnet_'+(connection?.roleKind??kind);if(connection?.database!==database||connection.user!==role||!connection.host?.startsWith('/'))throw fail('TON_LOCAL_DATABASE_REQUIRED');const {roleKind,...options}=connection;const db=new pg.Pool({...options,max:4,connectionTimeoutMillis:5000,statement_timeout:60000});db.on('error',()=>console.error('TON_DATABASE_UNAVAILABLE'));return db;}
export async function assertDatabase(db,kind,config){const rows=(await db.query('SELECT * FROM ton_'+(kind==='business'?'':kind+'_')+'instance')).rows;if(rows.length!==1||rows[0].network_id!==TON.id||rows[0].chain_id!==TON.chainId||kind==='business'&&rows[0].zerostate_root_hash!==config.zerostateRootHash)throw fail('TON_DATABASE_IDENTITY_MISMATCH');}
export const rpcFor=config=>createTonRpc({apiKey:secret(config.rpcKeyFile),expectedZerostateRootHash:config.zerostateRootHash,intervalMs:config.rpcIntervalMs??1100});
