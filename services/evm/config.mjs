import { readFileSync, statSync } from 'node:fs';
import pg from 'pg';
import { createEvmRpc } from './rpc.mjs';
import { network } from './domain.mjs';

export function protectedJson(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 65536 || process.platform !== 'win32' && (stat.mode & 0o007)) throw Error('Restricted EVM configuration file required');
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw Error('Invalid protected EVM configuration'); }
}
export function secret(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 8192 || process.platform !== 'win32' && (stat.mode & 0o007)) throw Error('Restricted EVM secret file required');
  return readFileSync(path, 'utf8').trim();
}
export function pool(connection, role) {
  if (typeof connection?.database !== 'string' || !/^blackchin_evm_[a-z0-9_]+$/.test(connection.database) || connection.user !== role) throw Error('Dedicated EVM database and service role required');
  if (!(connection.host?.startsWith('/') || connection.host === '127.0.0.1' || connection.ssl?.rejectUnauthorized === true)) throw Error('Local or certificate-verified PostgreSQL required');
  const result = new pg.Pool({ ...connection, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
  result.on('error', () => console.error('EVM database unavailable'));
  return result;
}
export function loadConfig(path = process.env.EVM_CONFIG_FILE) {
  const config = protectedJson(path), selected = network(config.networkId);
  if(config.policyMode!==undefined&&!['per-asset','network-usd'].includes(config.policyMode))throw Error('Unknown network policy mode');
  if (!Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw Error('Explicit loopback service port required');
  if (!/^(0|[1-9]\d*)$/.test(config.scannerStartHeight) || !['parity', 'direct-only'].includes(config.nativeTraceMode)) throw Error('Explicit scanner configuration required');
  return { ...config, chainId: selected.chainId };
}
export function rpcFor(config) {
  const sponsorship = config.bscFeeSponsorship;
  const bscFeeSponsorship = sponsorship && {
    policyId: sponsorship.policyId,
    childZeroAddress: sponsorship.childZeroAddress,
    apiKey: secret(sponsorship.apiKeyFile)
  };
  return createEvmRpc({ networkId: config.networkId, url: config.rpcUrl, tokenLogsUrl: config.tokenLogsUrl, expectedGenesisHash: config.genesisHash, confirmations: config.confirmations, minRequestIntervalMs: config.rpcMinIntervalMs ?? 0,readRetryLimit:config.rpcReadRetryLimit??0,scannerLogRangeEnabled:config.scannerLogRangeEnabled===true, bscFeeSponsorship });
}
export function roleFor(networkId, kind) { return 'evm_' + networkId.replaceAll('-', '_') + '_' + kind; }
export async function assertDatabase(db, kind, config) {
  const table = { business: 'evm_instance', signer: 'evm_signer_instance', authority: 'evm_authority_instance' }[kind];
  if (!table) throw Error('Invalid EVM database kind');
  const rows = (await db.query('SELECT * FROM ' + table)).rows;
  if (rows.length !== 1 || rows[0].network_id !== config.networkId || rows[0].chain_id !== config.chainId || kind === 'business' && rows[0].genesis_hash !== config.genesisHash) throw Error('EVM database identity mismatch');
}
