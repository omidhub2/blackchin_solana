import { readFileSync, statSync } from 'node:fs';
import pg from 'pg';
import { createTronRpc } from './execution-rpc.mjs';
import { network } from './domain.mjs';

export function protectedJson(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 65536 || process.platform !== 'win32' && (stat.mode & 0o007)) throw Error('Restricted TRON configuration file required');
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw Error('Invalid protected TRON configuration'); }
}
export function secret(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 8192 || process.platform !== 'win32' && (stat.mode & 0o007)) throw Error('Restricted TRON secret file required');
  return readFileSync(path, 'utf8').trim();
}
export function pool(connection, role) {
  if (typeof connection?.database !== 'string' || !/^blackchin_tron_[a-z0-9_]+$/.test(connection.database) || connection.user !== role) throw Error('Dedicated TRON database and service role required');
  if (!(connection.host?.startsWith('/') || connection.host === '127.0.0.1' || connection.ssl?.rejectUnauthorized === true)) throw Error('Local or certificate-verified PostgreSQL required');
  const result = new pg.Pool({ ...connection, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
  result.on('error', () => console.error('TRON database unavailable'));
  return result;
}
export function loadConfig(path = process.env.TRON_CONFIG_FILE) {
  const config = protectedJson(path), selected = network(config.networkId);
  if(config.policyMode!==undefined&&!['per-asset','network-usd'].includes(config.policyMode))throw Error('Unknown network policy mode');
  if (!Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw Error('Explicit loopback service port required');
  if (!/^(0|[1-9]\d*)$/.test(config.scannerStartHeight) || config.nativeTraceMode!=='direct-only') throw Error('Explicit scanner configuration required');
  return { ...config, chainId: selected.chainId };
}
export function rpcFor(config) { return createTronRpc({ networkId: config.networkId, url: config.rpcUrl, tokenLogsUrl: config.tokenLogsUrl, genesisBlockId: config.genesisHash, apiKey:config.rpcKeyFile?secret(config.rpcKeyFile):null }); }
export function roleFor(networkId, kind) { return networkId.replaceAll('-', '_') + '_' + kind; }
export async function assertDatabase(db, kind, config) {
  const table = { business: 'tron_instance', signer: 'tron_signer_instance', authority: 'tron_authority_instance' }[kind];
  if (!table) throw Error('Invalid TRON database kind');
  const rows = (await db.query('SELECT * FROM ' + table)).rows;
  if (rows.length !== 1 || rows[0].network_id !== config.networkId || rows[0].chain_id !== config.chainId || kind === 'business' && rows[0].genesis_hash !== config.genesisHash) throw Error('TRON database identity mismatch');
}
