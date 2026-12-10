import pg from 'pg';
import { readFile,stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createWalwelApp } from './app.mjs';
import { createWalwelAuth } from './auth.mjs';
import { createWalwelWallets } from './wallets.mjs';
import { createCoreClient } from './core.mjs';
import { createCipher, createEnvKeyProvider } from '../../../src/infrastructure/security/hd-envelope.js';
import { createWalwelProofCodec } from '../../../src/infrastructure/security/walwel-proof.js';
const env = process.env;
if (!env.WALWEL_DATABASE_URL || !env.WALWEL_ORIGIN)
    throw new Error('Dedicated Walwel database and origin required');
let url;
try {
    url = new URL(env.WALWEL_DATABASE_URL);
}
catch {
    throw new Error('Invalid Walwel database URL');
}
if (!url.pathname.match(/^\/walwel[a-z0-9_]*$/) || (!['localhost', '127.0.0.1'].includes(url.hostname) && url.searchParams.get('sslmode') !== 'verify-full'))
    throw new Error('Dedicated Walwel database with verified TLS required');
const db = new pg.Pool({ connectionString: env.WALWEL_DATABASE_URL, max: 5, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
db.on('error', () => process.stderr.write('Walwel database connection unavailable\n'));
const cipher = createCipher(createEnvKeyProvider({ ENCRYPTION_KEY: env.WALWEL_AUTH_ENCRYPTION_KEY }));
const auth = createWalwelAuth({ db, cipher, pepper: env.WALWEL_RECOVERY_PEPPER });
const proofFile=await stat(env.WALWEL_AUTHORITY_PROOF_KEY_FILE);
if(!proofFile.isFile()||proofFile.size>128||(proofFile.mode&0o077)!==0)throw new Error('Proof key file must have private permissions');
const key = (await readFile(env.WALWEL_AUTHORITY_PROOF_KEY_FILE, 'utf8')).trim();
if (!/^[a-f0-9]{64}$/i.test(key))
    throw new Error('Invalid dedicated proof key');
const proofCodec = createWalwelProofCodec({ key: Buffer.from(key, 'hex'), tenantId: env.WALWEL_TENANT_ID, network: env.WALWEL_NETWORK });
const core = createCoreClient({ baseUrl: env.WALWEL_CORE_URL, apiKey: env.WALWEL_CORE_API_KEY });
const identity = await core.request('GET', '/identity');
if (identity.tenantId !== env.WALWEL_TENANT_ID || identity.purpose !== 'walwel' || identity.network !== env.WALWEL_NETWORK || identity.remoteCustody !== true)
    throw new Error('The core credential must identify an isolated Walwel tenant with matching remote custody/network');
const wallets = createWalwelWallets({ db, core, auth, proofCodec, tenantId: env.WALWEL_TENANT_ID, network: env.WALWEL_NETWORK, executionEnabled: env.WALWEL_EXECUTION_ENABLED === 'true' });
await db.query('SELECT id FROM walwel_users LIMIT 0');
const schema=await readFile(new URL('./schema.sql',import.meta.url),'utf8');
const version=(await db.query('SELECT checksum FROM walwel_schema_migrations WHERE version=1')).rows[0];
if(version?.checksum!==createHash('sha256').update(schema).digest('hex'))throw new Error('Walwel schema history does not match this release');
const privileges=(await db.query(`SELECT r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolbypassrls,
    has_database_privilege(current_user,current_database(),'CREATE') AS database_ddl,
    has_schema_privilege(current_user,'public','CREATE') AS schema_ddl,
    has_table_privilege(current_user,'walwel_schema_migrations','UPDATE') AS migration_write
    FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
if(!privileges||Object.values(privileges).some(Boolean))throw new Error('Walwel requires a restricted runtime database identity');
const app = createWalwelApp({ db, auth, wallets, origin: env.WALWEL_ORIGIN, signupEnabled: env.WALWEL_SIGNUP_ENABLED === 'true' });
await app.listen({ host: '127.0.0.1', port: 3102 });
process.stdout.write('Walwel API listening on 127.0.0.1:3102\n');
for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, async () => { await app.close(); await db.end(); process.exit(0); });
