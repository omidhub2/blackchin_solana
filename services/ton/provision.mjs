import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {protectedJson} from './config.mjs';
import {TON} from './domain.mjs';

export function grants(kind){
  const prefix=`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE ALL ON DATABASE blackchin_ton_mainnet${kind==='business'?'':'_'+kind} FROM PUBLIC;`;
  if(kind==='business')return prefix+`
GRANT CONNECT ON DATABASE blackchin_ton_mainnet TO ton_mainnet_api,ton_mainnet_worker,ton_mainnet_reviewer;
GRANT USAGE ON SCHEMA public TO ton_mainnet_api,ton_mainnet_worker,ton_mainnet_reviewer;
GRANT SELECT ON ton_instance,ton_assets,ton_roots,ton_accounts,ton_withdrawals,ton_deposits,ton_scanner_cursors,ton_worker_health,ton_operations,ton_network_policies,ton_usd_reservations,ton_destinations,ton_withdrawal_history,ton_audit TO ton_mainnet_api,ton_mainnet_worker,ton_mainnet_reviewer;
GRANT INSERT ON ton_roots,ton_operations,ton_usd_reservations,ton_webhook_outbox TO ton_mainnet_api;
GRANT INSERT(network_id,tenant_id,id,account_id,idempotency_key,request_hash,asset_id,destination,amount_atomic,max_fee_atomic,status,signing_context) ON ton_withdrawals TO ton_mainnet_api;
GRANT UPDATE(next_index) ON ton_roots TO ton_mainnet_api;
GRANT UPDATE(is_hot) ON ton_accounts TO ton_mainnet_api;
GRANT SELECT,INSERT,UPDATE ON ton_webhook_endpoints TO ton_mainnet_api,ton_mainnet_worker;
GRANT SELECT,INSERT,DELETE ON ton_transport_nonces TO ton_mainnet_api;
GRANT SELECT,INSERT,UPDATE ON ton_roots,ton_accounts,ton_operations,ton_withdrawals,ton_scanner_cursors,ton_worker_health,ton_webhook_deliveries,ton_webhook_outbox TO ton_mainnet_worker;
GRANT SELECT,INSERT ON ton_seen_transactions,ton_deposits,ton_withdrawal_history TO ton_mainnet_worker;
GRANT UPDATE(released_at) ON ton_usd_reservations TO ton_mainnet_worker;
GRANT USAGE ON SEQUENCE ton_withdrawal_history_id_seq TO ton_mainnet_worker;
GRANT INSERT,UPDATE ON ton_assets,ton_network_policies,ton_destinations TO ton_mainnet_reviewer;
GRANT UPDATE(usd_micro) ON ton_usd_reservations TO ton_mainnet_reviewer;
GRANT INSERT ON ton_audit TO ton_mainnet_reviewer;
GRANT USAGE ON SEQUENCE ton_audit_id_seq TO ton_mainnet_reviewer;`;
  const role='ton_mainnet_'+kind;
  return prefix+`GRANT CONNECT ON DATABASE blackchin_ton_mainnet_${kind} TO ${role}; GRANT USAGE ON SCHEMA public TO ${role}; GRANT SELECT ON ton_${kind}_instance,ton_schema_migrations TO ${role}; GRANT SELECT,INSERT,DELETE ON ton_transport_nonces TO ${role};`+(kind==='authority'?`GRANT SELECT,INSERT,UPDATE ON ton_authority_requests TO ${role}; GRANT SELECT,INSERT ON ton_authority_audit TO ${role}; GRANT USAGE ON SEQUENCE ton_authority_audit_id_seq TO ${role};`:`GRANT SELECT,INSERT ON ton_signer_roots,ton_signer_grants,ton_signer_intents TO ${role};`);
}
export async function provision(config){
  const clients=[];
  try{
    for(const kind of ['business','signer','authority']){const connection=config.databases[kind],expected='blackchin_ton_mainnet'+(kind==='business'?'':'_'+kind);if(connection.database!==expected||connection.user!=='ton_mainnet_migrator'||!connection.host?.startsWith('/'))throw Error('Explicit TON migration target required');const client=new pg.Client(connection);await client.connect();const entry={kind,client,skip:false};clients.push(entry);const tables=(await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows;if(tables.length){if(!tables.some(row=>row.tablename==='ton_schema_migrations'))throw Error('Unknown existing TON database preserved');const expectedHash=createHash('sha256').update(await readFile(new URL('./sql/'+kind+'.sql',import.meta.url),'utf8')).digest('hex'),saved=(await client.query('SELECT checksum FROM ton_schema_migrations WHERE version=1')).rows[0];if(saved?.checksum!==expectedHash)throw Error('TON migration history mismatch');const identity=(await client.query('SELECT network_id,chain_id FROM ton_'+(kind==='business'?'':kind+'_')+'instance')).rows;if(identity.length!==1||identity[0].network_id!==TON.id||identity[0].chain_id!==TON.chainId)throw Error('TON identity mismatch');entry.skip=true;}}
    for(const {kind,client,skip}of clients){if(skip)continue;const original=await readFile(new URL('./sql/'+kind+'.sql',import.meta.url),'utf8'),sql=original.replace(/^BEGIN;\s*/,'').replace(/COMMIT;\s*$/,'');await client.query('BEGIN');try{await client.query(sql);await client.query('CREATE TABLE ton_schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');await client.query('INSERT INTO ton_schema_migrations(version,checksum) VALUES(1,$1)',[createHash('sha256').update(original).digest('hex')]);
      await client.query('INSERT INTO ton_'+(kind==='business'?'':kind+'_')+'instance(network_id,chain_id'+(kind==='business'?',zerostate_root_hash':'')+') VALUES($1,$2'+(kind==='business'?',$3':'')+')',kind==='business'?[TON.id,TON.chainId,config.zerostateRootHash]:[TON.id,TON.chainId]);
      if(kind==='business')await client.query("INSERT INTO ton_assets(network_id,id,symbol,name,kind,decimals,price_id,enabled) VALUES($1,$2,$3,'TON native coin','native',9,'the-open-network',true)",[TON.id,TON.id+':native',TON.symbol]);
      await client.query(grants(kind));await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}}
  }finally{for(const {client}of clients)await client.end();}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){try{await provision(protectedJson(process.argv[2]));console.log('TON isolated schemas and least-privilege roles installed. No service or payment started.');}catch{console.error('TON_PROVISION_FAILED');process.exitCode=1;}}
