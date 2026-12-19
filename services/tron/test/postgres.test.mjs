import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import pg from 'pg';
import {provision,bootstrapPlan} from '../provision.mjs';
import {GENESIS} from '../transactions.mjs';
const socket=process.env.TRON_TEST_SOCKET;
test('real PostgreSQL provisions only empty TRON targets and enforces API/private custody separation',{skip:!socket},async()=>{
 if(!socket.startsWith('/tmp/blackchin-tron-pg-test-'))throw Error('Explicit private temporary cluster required');
 const info=await stat(socket);if(info.uid!==process.getuid()||info.mode&0o077)throw Error('Private owned socket required');
 const connect=extra=>new pg.Client({host:socket,port:33462,user:process.env.USER,...extra});
 const admin=connect({database:'postgres'});await admin.connect();
 try{
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'blackchin_tron%'")).rows[0].n,0,'Never touch an existing database');
  for(const statement of bootstrapPlan('tron-mainnet').split('\n'))await admin.query(statement);
  const databases=Object.fromEntries(['business','signer','authority'].map(kind=>[kind,{host:socket,database:'blackchin_tron_mainnet'+(kind==='business'?'':'_'+kind),user:'tron_mainnet_migrator'}]));
  await provision({networkId:'tron-mainnet',genesisHash:GENESIS,databases},{connect:connection=>connect(connection)});
  const api=connect({user:'tron_mainnet_api',database:'blackchin_tron_mainnet'});await api.connect();
  try{
   const rights=(await api.query("SELECT current_user,has_table_privilege(current_user,'tron_network_policies','UPDATE') AS policy,has_table_privilege(current_user,'tron_assets','UPDATE') AS token,has_table_privilege(current_user,'tron_usd_reservations','UPDATE') AS evidence")).rows[0];
   assert.deepEqual(rights,{current_user:'tron_mainnet_api',policy:false,token:false,evidence:false});
   assert.equal((await api.query('SELECT symbol,decimals FROM tron_assets')).rows[0].symbol,'TRX');
  }finally{await api.end();}
  const forbidden=connect({user:'tron_mainnet_api',database:'blackchin_tron_mainnet_signer'});
  await assert.rejects(forbidden.connect(),error=>error.code==='42501');await forbidden.end().catch(()=>{});
  await assert.rejects(provision({networkId:'tron-mainnet',genesisHash:GENESIS,databases},{connect:connection=>connect(connection)}),/not empty/);
 }finally{await admin.end();}
});
