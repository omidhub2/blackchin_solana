import { createWalwelProofCodec } from '../src/infrastructure/security/walwel-proof.js';
import { createCollectionPolicy } from '../src/infrastructure/security/authority-collection-policy.js';
import { assertCustodyNetwork } from '../src/infrastructure/security/custody-network.js';
import { readFileSync, statSync } from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import { Connection } from '@solana/web3.js';
import pg from 'pg';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { createAuthorityServer } from '../src/infrastructure/security/authority-server.js';

function secret(name) {
  const path = process.env[name];
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0) throw new Error('Invalid authority secret file');
  return readFileSync(path, 'utf8').trim();
}
try {
  const network = process.env.AUTHORITY_SOLANA_NETWORK ?? 'devnet';
  const genesis = assertCustodyNetwork(network);
  const config = JSON.parse(secret('AUTHORITY_DATABASE_CONFIG_FILE'));
  if (typeof config.host !== 'string' || !config.host.startsWith('/')) throw new Error('Local authority database socket is required');
  const db = new pg.Pool({ ...config, max: 4, connectionTimeoutMillis: 3000 });
  db.on('error', () => console.error('Authority database connection lost'));
  let registry = null, collectionPolicy = null;
  if (process.env.AUTHORITY_WALLET_REGISTRY_CONFIG_FILE) {
    const registryConfig=JSON.parse(secret('AUTHORITY_WALLET_REGISTRY_CONFIG_FILE'));
    if (typeof registryConfig.host!=='string'||!registryConfig.host.startsWith('/')) throw new Error('Local public signer registry required');
    registry=new pg.Pool({...registryConfig,max:2,connectionTimeoutMillis:3000,query_timeout:3000});
    registry.on('error',()=>console.error('Public signer registry unavailable'));
    collectionPolicy=createCollectionPolicy(registry);
  }
  const walwelProofCodec=process.env.WALWEL_AUTHORITY_PROOF_KEY_FILE ? createWalwelProofCodec({
    key:Buffer.from(secret('WALWEL_AUTHORITY_PROOF_KEY_FILE'),'hex'),tenantId:process.env.WALWEL_TENANT_ID,network
  }):null;
  if(process.env.WALWEL_AUTHORITY_ONLY==='true'&&!walwelProofCodec)throw new Error('Walwel proof configuration required');
  const key = createPrivateKey(secret('AUTHORITY_PRIVATE_KEY_FILE'));
  const rpcUrl = new URL(process.env.AUTHORITY_SOLANA_RPC_URL);
  if (rpcUrl.protocol !== 'https:' || rpcUrl.username || rpcUrl.password || rpcUrl.hash) throw new Error('Invalid independent RPC URL');
  const rpc = new Connection(rpcUrl.toString(), { commitment: 'confirmed', disableRetryOnRateLimit: true,
    fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(3000), redirect: 'error' }) });
  const socketPath = process.env.AUTHORITY_SOCKET_PATH;
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/')) throw new Error('Absolute authority socket is required');
  const server = createAuthorityServer({ socketPath, token: secret('AUTHORITY_TOKEN_FILE'), health: async () => { await db.query('SELECT authorization_mode FROM signer_authority_approvals LIMIT 0'); if (registry) { await registry.query('SELECT tenant_id,wallet_id,network,active FROM signer_roots LIMIT 0'); await registry.query('SELECT tenant_id,wallet_id,account_index,public_key,active FROM signer_children LIMIT 0'); } if (!Number.isSafeInteger(await rpc.getSlot('confirmed'))) throw new Error('RPC unavailable'); if (await rpc.getGenesisHash() !== genesis) throw new Error('Invalid network'); }, audit: (event) => console.info(JSON.stringify({ event })), authorize: createIndependentAuthority({ db, privateKey: key, rpc, network, collectionPolicy, walwelProofCodec, walwelOnly: process.env.WALWEL_AUTHORITY_ONLY === 'true', reviewEnabled: process.env.AUTHORITY_REVIEW_ENABLED === 'true' }) });
  server.on('error', () => { console.error('Authority listener failed'); process.exitCode = 1; db.end(); });
  server.listen(socketPath);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(async () => { await db.end(); await registry?.end(); }); });
} catch { console.error('Independent authority startup failed'); process.exitCode = 1; }
