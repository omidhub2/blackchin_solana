// Explicit, additive provisioning of pre-created EMPTY TRON databases only.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { network, assetId } from './domain.mjs';
import { protectedJson, roleFor } from './config.mjs';

export function databaseNames(networkId) {
  network(networkId);const name='blackchin_'+networkId.replaceAll('-','_');
  return {business:name,signer:name+'_signer',authority:name+'_authority'};
}
const quoted=name=>{if(!/^[a-z][a-z0-9_]{0,62}$/.test(name))throw Error('Invalid SQL identity');return '"'+name+'"';};
export function bootstrapPlan(networkId) {
  const names=databaseNames(networkId),roles=['migrator','api','worker','reviewer','signer','authority'].map(kind=>roleFor(networkId,kind));
  return [...roles.map(role=>`CREATE ROLE ${quoted(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;`),
    ...Object.values(names).map(name=>`CREATE DATABASE ${quoted(name)} OWNER ${quoted(roleFor(networkId,'migrator'))};`)].join('\n');
}
export function grants(networkId,kind) {
  const names=databaseNames(networkId),api=quoted(roleFor(networkId,'api')),worker=quoted(roleFor(networkId,'worker')),reviewer=quoted(roleFor(networkId,'reviewer'));
  const prefix=`REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE ALL ON DATABASE ${quoted(names[kind])} FROM PUBLIC;\n`;
  if(kind==='business')return prefix+`
GRANT CONNECT ON DATABASE ${quoted(names.business)} TO ${api},${worker},${reviewer};
GRANT USAGE ON SCHEMA public TO ${api},${worker},${reviewer};
GRANT SELECT ON tron_instance,tron_assets,tron_roots,tron_accounts,tron_policies,tron_destinations,tron_withdrawals,tron_operations,tron_chain_events,tron_scanner_cursor,tron_audit,tron_worker_health,tron_receipts,tron_withdrawal_history TO ${api},${worker},${reviewer};
GRANT SELECT,INSERT,DELETE ON tron_transport_nonces TO ${api};
GRANT SELECT,INSERT ON tron_roots,tron_accounts,tron_withdrawals,tron_operations,tron_nonce_reservations TO ${api};
GRANT UPDATE(next_index) ON tron_roots TO ${api};
GRANT UPDATE(is_hot) ON tron_accounts TO ${api};
GRANT SELECT,INSERT,UPDATE ON tron_webhook_endpoints TO ${api},${worker};
GRANT SELECT,INSERT,UPDATE ON tron_outbox TO ${api},${worker};
GRANT SELECT,INSERT,UPDATE ON tron_roots,tron_accounts,tron_operations,tron_withdrawals,tron_nonce_reservations,tron_scanner_cursor,tron_worker_health TO ${worker};
GRANT INSERT ON tron_receipts,tron_chain_events TO ${worker};
GRANT INSERT ON tron_audit TO ${reviewer};
GRANT USAGE ON SEQUENCE tron_audit_id_seq TO ${reviewer};
GRANT INSERT,UPDATE ON tron_assets,tron_policies,tron_destinations TO ${reviewer};
GRANT SELECT ON tron_network_policies,tron_usd_reservations TO ${api},${worker},${reviewer};
GRANT INSERT ON tron_usd_reservations TO ${api};
GRANT INSERT,UPDATE ON tron_network_policies TO ${reviewer};`;
  const role=quoted(roleFor(networkId,kind));
  return prefix+`GRANT CONNECT ON DATABASE ${quoted(names[kind])} TO ${role}; GRANT USAGE ON SCHEMA public TO ${role};
GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA public TO ${role};
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${role};
GRANT DELETE ON tron_transport_nonces TO ${role};`+(kind==='authority'?`GRANT UPDATE ON tron_authority_requests TO ${role};`:'');
}
export async function provision(config,{connect=connection=>new pg.Client(connection)}={}) {
  const selected=network(config.networkId),names=databaseNames(config.networkId);
  if(!/^[0-9a-f]{64}$/.test(config.genesisHash))throw Error('Explicit pinned genesis hash required');
  // All identities and emptiness checks finish BEFORE any schema is installed.
  const clients=[];
  try {
    for(const kind of ['business','signer','authority']) {
      const connection=config.databases?.[kind];
      if(connection?.database!==names[kind]||connection?.user!==roleFor(config.networkId,'migrator')||!connection.host?.startsWith('/'))throw Error('Explicit local peer TRON migrator connection required');
      const client=connect(connection);await client.connect();clients.push({kind,client});
      const target=(await client.query('SELECT current_database() AS database,current_user AS role')).rows[0];
      if(target.database!==names[kind]||target.role!==connection.user)throw Error('TRON migration target mismatch');
      const tables=(await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows;
      if(tables.length)throw Error('TRON target is not empty. Refusing to modify existing history.');
    }
    for(const {kind,client}of clients) {
      const sql=await readFile(new URL('./sql/'+kind+'.sql',import.meta.url),'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        if(kind==='business') {
          const usd=await readFile(new URL('./sql/002_network_usd_policy.sql',import.meta.url),'utf8');await client.query(usd);
          await client.query('INSERT INTO tron_schema_migrations(version,checksum) VALUES(2,$1)',[createHash('sha256').update(usd).digest('hex')]);
          await client.query('INSERT INTO tron_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)',[config.networkId,selected.chainId,config.genesisHash]);
          await client.query('INSERT INTO tron_schema_migrations(version,checksum) VALUES(1,$1)',[createHash('sha256').update(sql).digest('hex')]);
          await client.query("INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native',$3,6,true)",[config.networkId,assetId(config.networkId),selected.symbol]);
        }else await client.query('INSERT INTO tron_'+kind+'_instance(network_id,chain_id) VALUES($1,$2)',[config.networkId,selected.chainId]);
        await client.query(grants(config.networkId,kind));await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}
    }
  }finally{for(const {client}of clients)await client.end();}
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  if(process.argv[2]==='--plan')console.log(bootstrapPlan(process.argv[3]));
  else if(process.argv[2]==='--install'&&process.argv[3]) {
    await provision(protectedJson(process.argv[3]));console.log('New TRON databases initialized. No service started, token enabled or payment sent.');
  }else throw Error('Use --plan NETWORK_ID or --install ROOT_ONLY_CONFIG_FILE');
}
