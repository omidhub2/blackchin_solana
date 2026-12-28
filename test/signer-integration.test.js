import { exerciseMainnetProfile } from './helpers/mainnet-profile.js';
import test from 'node:test';
import { exerciseAuthorityRotation } from './helpers/custody-rotation.js';
import { exerciseMigrationRehearsal } from './helpers/custody-migration.js';
import { createCustodyProbe } from '../src/infrastructure/security/custody-probe.js';
import { exerciseCustodyHttp } from './helpers/custody-http.js';
import { exerciseVaultAgent } from './helpers/custody-vault-agent.js';
import { exerciseCrashAndConcurrency } from './helpers/custody-crash.js';
import { startPersistentTestVault, exerciseRecovery } from './helpers/custody-recovery.js';
import { exerciseFinancialFlow } from './helpers/financial-flow.js';
import { fundDisposableDevnetWallet } from './tools/fund-devnet-wallet.mjs';
import pg from 'pg';
import { runMigrations, loadMigrationFiles } from '../scripts/migrate.js';
import { createTenantWalletService } from '../src/core/tenant-wallets/tenant-wallet.service.js';
import { createCipher, createEnvKeyProvider } from '../src/infrastructure/security/hd-envelope.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { createAuthorityServer } from '../src/infrastructure/security/authority-server.js';
import { createAuthorityClient } from '../src/infrastructure/security/authority-client.js';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Connection, PublicKey, Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { createRemoteWalletSigner } from '../src/infrastructure/security/remote-wallet-signer.js';
import { createEnvelopeCrypto } from '../src/infrastructure/security/envelope-crypto.js';
import { createVaultTransitKeyProvider } from '../src/infrastructure/security/vault-transit-key-provider.js';
import { createUnixSignerClient } from '../src/infrastructure/security/unix-signer-client.js';

const liveDevnet = process.env.RUN_SIGNER_DEVNET === '1';
const enabled = process.env.RUN_SIGNER_INTEGRATION === '1' || liveDevnet;
const loadSeconds = Number(process.env.CUSTODY_LOAD_SECONDS ?? 0);
if (!Number.isInteger(loadSeconds) || loadSeconds < 0 || loadSeconds > 900) throw new Error('Invalid custody load duration');
function devnetConnection(endpoint) {
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw new Error('Invalid Devnet RPC configuration');
  return new Connection(endpoint, { commitment: 'confirmed', disableRetryOnRateLimit: true,
    fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'error' }) });
}
test(liveDevnet ? 'disposable Devnet transfer through the independent authority and Rust signer' : 'independent signer with disposable PostgreSQL, Vault, authority and Unix socket', { skip: !enabled, timeout: 300000 + loadSeconds * 1000 }, async () => {
  if (process.env.CUSTODY_TEST_LIMITS === '1') {
    assert.equal(readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim(), '1073741824');
    const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/).map(Number);
    assert.equal(quota / period, 1);
  }
  const directory = mkdtempSync(join(tmpdir(), 'blackchin-signer-'));
  const socketDirectory = join(directory, 'pg');
  mkdirSync(socketDirectory);
  chmodSync(socketDirectory, 0o777);
  const suffix = randomUUID();
  const pgName = `blackchin-pg-${suffix}`;
  let vaultName = `blackchin-vault-${suffix}`;
  const vaultContainers = [vaultName];
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const wait = async (check, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try { if (await check()) return; } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('Disposable service did not become ready');
  };
  let child;
  let authorityServer;
  let authorityDb;
  let authorityAdmin;
  let appDb;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  };
  try {
    docker('run', '-d', '--name', pgName, ...(process.env.CUSTODY_TEST_RUN_ID ? ['--label', `blackchin.test.run=${process.env.CUSTODY_TEST_RUN_ID}`] : []), ...(process.env.CUSTODY_TEST_LIMITS === '1' ? ['--cpus', '0.5', '--memory', '768m'] : []), '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
      '--mount', `type=bind,src=${socketDirectory},dst=/var/run/postgresql`,
      'postgres:16', 'postgres', '-c', 'listen_addresses=', '-c', 'unix_socket_permissions=0777');
    await wait(() => docker('exec', pgName, 'cat', '/proc/1/comm') === 'postgres' && docker('exec', pgName, 'pg_isready', '-U', 'postgres').includes('accepting connections'));
    const schema = execFileSync('cat', ['nitro/signer-server/schema.sql']);
    execFileSync('docker', ['exec', '-i', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], { input: schema, stdio: ['pipe', 'pipe', 'pipe'] });
    const persistentVault = await startPersistentTestVault({ docker, name: vaultName, wait });
    const { rootToken, unsealKey } = persistentVault;
    let address = persistentVault.address;
    async function vault(path, body) {
      const response = await fetch(`${address}/v1/${path}`, { method: 'POST', headers: {
        'X-Vault-Token': rootToken, 'Content-Type': 'application/json'
      }, body: JSON.stringify(body) });
      assert.ok(response.ok, `Vault setup ${path} failed`);
      return response.status === 204 ? {} : response.json();
    }
    await vault('sys/mounts/transit', { type: 'transit' });
    await vault('transit/keys/blackchin-envelope', { type: 'aes256-gcm96', exportable: false, allow_plaintext_backup: false });
    await vault('sys/policies/acl/signer-test', { policy: 'path "transit/encrypt/blackchin-envelope" { capabilities=["update"] }\npath "transit/decrypt/blackchin-envelope" { capabilities=["update"] }' });
    const restricted = await vault('auth/token/create', { policies: ['signer-test'], no_default_policy: true, ttl: '10m' });
    const token = randomBytes(32).toString('hex');
    for (const [name, content] of Object.entries({ token, vault: restricted.auth.client_token, database: `host=${socketDirectory} user=postgres dbname=postgres connect_timeout=3` })) {
      writeFileSync(join(directory, name), content, { mode: 0o600 });
    }
    // Public BIP39 regression fixture. This material never holds real funds.
    const legacyPhrase = Array(23).fill('abandon').concat('art').join(' ');
    const legacyCipher = createCipher(createEnvKeyProvider({ ENCRYPTION_KEY: 'a'.repeat(64), ENCRYPTION_KEY_V2: 'b'.repeat(64) }));
    const legacyEncrypted = legacyCipher.encrypt(legacyPhrase, { aad: 'hd_wallets:12345:mnemonic:v1' });
    const legacySnapshot = { tenantId: '42', hdWalletId: '12345', network: 'devnet', keyVersion: 2,
      ...legacyEncrypted, children: [
        { accountIndex: 0, publicKey: '3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx' },
        { accountIndex: 1, publicKey: '5frqxtii9LeGq2bz3dSNokvZcEooF483MzeU24JrhcTA' }
      ] };
    const legacyPath = join(directory, 'legacy-snapshot.json');
    const legacyKeyPath = join(directory, 'legacy-keys.json');
    const convertedPath = join(directory, 'converted-envelope.json');
    writeFileSync(legacyPath, JSON.stringify(legacySnapshot), { mode: 0o600 });
    writeFileSync(legacyKeyPath, JSON.stringify({ versions: { '1': 'a'.repeat(64), '2': 'b'.repeat(64) } }), { mode: 0o600 });
    const converter = resolve('nitro/signer-server/target/debug/legacy-envelope');
    const convert = (...args) => execFileSync(converter, args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'], env: {
      PATH: process.env.PATH, VAULT_ADDR: address, VAULT_SIGNER_TOKEN_FILE: join(directory, 'vault')
    } });
    assert.equal(JSON.parse(convert(legacyPath, legacyKeyPath)).verifiedChildren, 2);
    assert.equal(JSON.parse(convert(legacyPath, legacyKeyPath, '--seal-output', convertedPath)).databaseChanges, false);
    assert.throws(() => convert(legacyPath, legacyKeyPath, '--seal-output', convertedPath));
    const converted = JSON.parse(readFileSync(convertedPath, 'utf8'));
    const interoperable = createEnvelopeCrypto(createVaultTransitKeyProvider({ address, token: restricted.auth.client_token }));
    const convertedPhrase = await interoperable.decrypt(converted.envelope, { aad: 'blackchin:tenant:42:hd-wallet:12345:network:devnet:purpose:mnemonic:v1' });
    assert.equal(convertedPhrase.toString(), legacyPhrase);
    convertedPhrase.fill(0);
    await vault('transit/keys/blackchin-envelope/rotate', {});
    const rotatedPath = join(directory, 'converted-envelope-v2.json');
    convert(legacyPath, legacyKeyPath, '--seal-output', rotatedPath);
    assert.equal(JSON.parse(readFileSync(rotatedPath, 'utf8')).envelope.keyVersion, 2);
    const retainedVersion = await interoperable.decrypt(converted.envelope, { aad: 'blackchin:tenant:42:hd-wallet:12345:network:devnet:purpose:mnemonic:v1' });
    assert.equal(retainedVersion.toString(), legacyPhrase);
    retainedVersion.fill(0);
    await assert.rejects(() => interoperable.decrypt(converted.envelope, { aad: 'blackchin:tenant:43:hd-wallet:12345:network:devnet:purpose:mnemonic:v1' }));
    const alteredSnapshot = { ...legacySnapshot, children: [{ accountIndex: 0, publicKey: Keypair.generate().publicKey.toBase58() }] };
    writeFileSync(legacyPath, JSON.stringify(alteredSnapshot));
    assert.throws(() => convert(legacyPath, legacyKeyPath));
    writeFileSync(legacyPath, JSON.stringify({ ...legacySnapshot, hdWalletId: '12346' }));
    assert.throws(() => convert(legacyPath, legacyKeyPath));
    assert.equal(docker('exec', pgName, 'psql', '-U', 'postgres', '-Atc', 'SELECT count(*) FROM signer_roots'), '0');
    let authority = generateKeyPairSync('ed25519');
    docker('exec', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE authority_test');
    execFileSync('docker', ['exec', '-i', pgName, 'psql', '-U', 'postgres', '-d', 'authority_test', '-v', 'ON_ERROR_STOP=1'], {
      input: [
        'CREATE ROLE "blackchin-authority" NOLOGIN;',
        ...['authority-schema.sql', 'authority-review-schema.sql', 'authority-collection-schema.sql']
          .map(file => readFileSync('nitro/signer-server/' + file, 'utf8').replaceAll('blackchin_authority_mainnet', 'authority_test')),
        readFileSync('apps/walwel/server/authority-schema.sql', 'utf8')
      ].join('\n'), stdio: ['pipe', 'pipe', 'pipe']
    });
    docker('exec', pgName, 'psql', '-U', 'postgres', '-d', 'authority_test', '-v', 'ON_ERROR_STOP=1', '-c',
      'CREATE ROLE authority_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT SELECT,UPDATE(request_hash,capability) ON signer_authority_approvals TO authority_runtime');
    authorityDb = new pg.Pool({ host: socketDirectory, user: 'authority_runtime', database: 'authority_test', connectionTimeoutMillis: 3000 });
    authorityDb.on('error', () => {});
    authorityAdmin = new pg.Pool({ host: socketDirectory, user: 'postgres', database: 'authority_test', connectionTimeoutMillis: 3000 });
    authorityAdmin.on('error', () => {});
    await assert.rejects(() => authorityDb.query("INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at) VALUES('forged-approval-0001','{}',5000,now()+interval '1 minute')"), (error) => error.code === '42501');
    const approve = (reference, context) => authorityAdmin.query(`INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at)
      VALUES($1,$2::jsonb,5000,now()+interval '5 minutes')`, [reference, JSON.stringify(context)]);
    const authoritySocket = join(directory, 'authority.sock');
    const authorityToken = randomBytes(32).toString('hex');
    let fee = 5000;
    const liveRpc = liveDevnet ? devnetConnection(process.env.DEVNET_TEST_RPC_URL ?? 'https://api.devnet.solana.com') : null;
    if (liveRpc) assert.equal(await liveRpc.getGenesisHash(), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
    const authorityRpc = liveRpc ?? {
      async getGenesisHash() { return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; },
      async isBlockhashValid() { return { value: true }; },
      async getFeeForMessage() { return { value: fee }; }
    };
    authorityServer = createAuthorityServer({ socketPath: authoritySocket, token: authorityToken,
      health: async () => { await authorityDb.query('SELECT 1'); },
      authorize: createIndependentAuthority({ db: authorityDb, privateKey: authority.privateKey, rpc: authorityRpc }) });
    authorityServer.listen(authoritySocket);
    await once(authorityServer, 'listening');
    const requestAuthorization = createAuthorityClient({ socketPath: authoritySocket, token: authorityToken });
    const baseContext = { tenantId: '42', hdWalletId: '7', network: 'devnet', accountIndex: 0 };
    let authorityPublic = new PublicKey(authority.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toBase58();
    const socketPath = join(directory, 'signer.sock');
    const environment = () => ({
      PATH: process.env.PATH, SIGNER_SOCKET_PATH: socketPath, SIGNER_TOKEN_FILE: join(directory, 'token'),
      SIGNER_DATABASE_CONFIG_FILE: join(directory, 'database'), SIGNER_AUTHORITY_PUBLIC_KEY: authorityPublic,
      VAULT_ADDR: address, VAULT_SIGNER_TOKEN_FILE: join(directory, 'vault')
    });
    const start = async () => {
      child = spawn(resolve('nitro/signer-server/target/debug/blackchin-signer-server'), [], { stdio: ['ignore', 'pipe', 'pipe'], env: environment() });
      // Drain audit output continuously: an unread pipe blocks a long-lived signer.
      child.stdout.resume();
      child.stderr.resume();
      await wait(() => { if (child.exitCode !== null) throw new Error('signer exited'); return existsSync(socketPath); });
    };
    await start();
    if (!liveDevnet) await exerciseMainnetProfile({directory,socketDirectory,environment,token,authority,authorityDb,approve,wait});
    const client = createUnixSignerClient({ socketPath, bearerToken: token });
    const signerProbe = createCustodyProbe({ socketPath, token });
    const authorityProbe = createCustodyProbe({ socketPath: authoritySocket, token: authorityToken });
    assert.equal(await signerProbe(), true);
    assert.equal(await authorityProbe(), true);
    await assert.rejects(createCustodyProbe({ socketPath, token: 'x'.repeat(64) }));
    await assert.rejects(createCustodyProbe({ socketPath: authoritySocket, token: 'x'.repeat(64) }));
    assert.equal(docker('exec', pgName, 'psql', '-U', 'postgres', '-Atc', 'SELECT count(*) FROM signer_requests'), '0');
    const authorize = (overrides = {}) => {
      const payload = Buffer.from(JSON.stringify({ version: 1, nonce: randomUUID(), expiresAt: Math.floor(Date.now() / 1000) + 100,
        operation: 'create', tenantId: '42', hdWalletId: '7', network: 'devnet', accountIndex: 0, ...overrides }));
      return { payload: payload.toString('base64'), signature: sign(null, payload, authority.privateKey).toString('base64') };
    };
    await approve('root-create-approval-0001', { ...baseContext, operation: 'create' });
    const created = await client.execute(await requestAuthorization({ ...baseContext, operation: 'create', approvalReference: 'root-create-approval-0001' }));
    await approve('root-derive-approval-0001', { ...baseContext, operation: 'derive' });
    const derived = await client.execute(await requestAuthorization({ ...baseContext, operation: 'derive', approvalReference: 'root-derive-approval-0001' }));
    assert.equal(created.publicKey, derived.publicKey);
    docker('exec', pgName, 'psql', '-U', 'postgres', '-c', 'CREATE DATABASE app_test');
    appDb = new pg.Pool({ host: socketDirectory, user: 'postgres', database: 'app_test', connectionTimeoutMillis: 3000 });
    appDb.on('error', () => {});
    const migrationDirectory = join(directory, 'prior-migrations');
    mkdirSync(migrationDirectory);
    for (const migration of await loadMigrationFiles()) {
      if (migration.version !== '0019') writeFileSync(join(migrationDirectory, migration.filename), migration.sql);
    }
    await runMigrations({ pool: appDb, migrationsDir: migrationDirectory, logger: { log() {}, info() {}, error() {} } });
    await appDb.query("INSERT INTO tenants(id,tenant_code,display_name,status) VALUES(42,'signer-integration','Signer integration','active')");
    await appDb.query(`INSERT INTO hd_wallets(id,tenant_id,network,derivation_scheme,derivation_path_template,mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,status)
      VALUES(700000,42,'devnet','solana-bip44','test-path','existing-ciphertext','existing-iv','existing-tag','disabled')`);
    await runMigrations({ pool: appDb, logger: { log() {}, info() {}, error() {} } });
    assert.deepEqual((await appDb.query('SELECT mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,custody_provider FROM hd_wallets WHERE id=700000')).rows[0],
      { mnemonic_encrypted: 'existing-ciphertext', mnemonic_iv: 'existing-iv', mnemonic_auth_tag: 'existing-tag', custody_provider: 'legacy' });
    const walletDependencies = { db: appDb, network: 'devnet', keyProvider: createEnvKeyProvider({ ENCRYPTION_KEY: '9'.repeat(64) }),
      cipher: { encrypt() { throw new Error('Node must not encrypt root material'); }, decrypt() { throw new Error('Node must not decrypt root material'); } },
      remoteWalletCustody: { async execute(context) { return client.execute(await requestAuthorization(context)); } } };
    const wallets = createTenantWalletService(walletDependencies);
    const reservedRoot = await wallets.createHdWallet({ tenantId: '42', label: 'Rust custody integration' });
    assert.equal(reservedRoot.wallet.status, 'provisioning');
    assert.equal(reservedRoot.recovery, null);
    const rootId = reservedRoot.wallet.id;
    const createContext = { operation: 'create', tenantId: '42', hdWalletId: rootId, network: 'devnet', accountIndex: 0 };
    await approve(reservedRoot.provisioning.approvalReference, createContext);
    const provisioned = await wallets.provisionHdWallet({ tenantId: '42', hdWalletId: rootId });
    assert.equal(provisioned.wallet.status, 'active');
    for (const accountIndex of [0,1,2,3,4]) await approve(`hd-wallet-derive:42:${rootId}:${accountIndex}`, { ...createContext, operation: 'derive', accountIndex });
    const children = await wallets.createAccounts('42', rootId, { count: 5 });
    assert.equal(children.accounts.length, 5);
    for (const accountIndex of [5,6]) await approve(`hd-wallet-derive:42:${rootId}:${accountIndex}`, { ...createContext, operation:'derive',accountIndex });
    const additional = await wallets.createAccounts('42', rootId, { count:2 });
    const hierarchy = [...children.accounts,...additional.accounts];
    assert.equal(new Set(hierarchy.map(account=>account.publicKey)).size,7);
    assert.deepEqual(hierarchy.map(account=>account.accountIndex),[0,1,2,3,4,5,6]);
    assert.ok(hierarchy.every(account=>String(account.hdWalletId)===String(rootId)));
    assert.equal(String((await appDb.query('SELECT next_account_index FROM hd_wallets WHERE id=$1',[rootId])).rows[0].next_account_index),'7');
    assert.equal(children.accounts[0].publicKey, provisioned.publicKey);
    const storedRoot = (await appDb.query('SELECT mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,custody_provider FROM hd_wallets WHERE id=$1', [rootId])).rows[0];
    assert.deepEqual(storedRoot, { mnemonic_encrypted: null, mnemonic_iv: null, mnemonic_auth_tag: null, custody_provider: 'rust-remote' });
    await assert.rejects(() => wallets.revealMnemonicForSigning('42', rootId), (error) => error.code === 'LOCAL_KEY_CUSTODY_DISABLED');
    await assert.rejects(() => wallets.consumeRecoveryPhrase({ tenantId: '42', hdWalletId: rootId, confirm: true }), (error) => error.code === 'REMOTE_RECOVERY_REQUIRED');
    await approve('root-disable-approval-0001', { ...createContext, operation: 'set-root-status', active: false });
    const disabled = await wallets.updateStatus('42', rootId, 'disabled', { approvalReference: 'root-disable-approval-0001' });
    assert.equal(disabled.status, 'disabled');
    await approve('root-disabled-probe-0001', { ...createContext, operation: 'derive' });
    // A fresh signed grant must also fail in Rust while the root is disabled.
    const disabledProbe = await requestAuthorization({ ...createContext, operation: 'derive', approvalReference: 'root-disabled-probe-0001' });
    await assert.rejects(() => client.execute(disabledProbe));
    await approve('root-enable-approval-0001', { ...createContext, operation: 'set-root-status', active: true });
    assert.equal((await wallets.updateStatus('42', rootId, 'active', { approvalReference: 'root-enable-approval-0001' })).status, 'active');
    await approve('child-disable-approval-0001', { ...createContext, operation: 'set-child-status', accountIndex: 1, active: false });
    await wallets.setAccountStatus('42', children.accounts[1].publicKey, 'disabled', { approvalReference: 'child-disable-approval-0001' });
    await approve('child-disabled-probe-0001', { ...createContext, operation: 'derive', accountIndex: 1 });
    await assert.rejects(async () => client.execute(await requestAuthorization({ ...createContext, operation: 'derive', accountIndex: 1, approvalReference: 'child-disabled-probe-0001' })));
    let failActivation = true;
    const interruptedDb = {
      query: appDb.query.bind(appDb),
      async connect() {
        const connection = await appDb.connect();
        return { release: () => connection.release(), async query(sql, params) {
          if (failActivation && String(sql).includes("SET status='active'")) {
            failActivation = false;
            throw new Error('simulated application activation failure');
          }
          return connection.query(sql, params);
        } };
      }
    };
    const interruptedWallets = createTenantWalletService({ ...walletDependencies, db: interruptedDb });
    const interruptedRoot = await interruptedWallets.createHdWallet({ tenantId: '42' });
    const interruptedId = interruptedRoot.wallet.id;
    await approve(interruptedRoot.provisioning.approvalReference, { ...createContext, hdWalletId: interruptedId });
    await assert.rejects(() => interruptedWallets.provisionHdWallet({ tenantId: '42', hdWalletId: interruptedId }), /simulated application activation failure/);
    assert.equal((await interruptedWallets.getHdWallet('42', interruptedId)).status, 'provisioning');
    await approve(`hd-wallet-recover:42:${interruptedId}`, { ...createContext, hdWalletId: interruptedId, operation: 'derive' });
    assert.equal((await interruptedWallets.provisionHdWallet({ tenantId: '42', hdWalletId: interruptedId, recoverExisting: true })).wallet.status, 'active');
    assert.equal(docker('exec', pgName, 'psql', '-U', 'postgres', '-Atc', `SELECT count(*) FROM signer_roots WHERE tenant_id='42' AND wallet_id='${interruptedId}'`), '1');
    const destination = liveDevnet && process.env.DEVNET_TEST_DESTINATION ? new PublicKey(process.env.DEVNET_TEST_DESTINATION) : Keypair.generate().publicKey;
    const tx = new Transaction({ feePayer: new PublicKey(created.publicKey), recentBlockhash: Keypair.generate().publicKey.toBase58() })
      .add(SystemProgram.transfer({ fromPubkey: new PublicKey(created.publicKey), toPubkey: destination, lamports: 42 }));
    const message = tx.serializeMessage().toString('base64');
    const grant = authorize({ operation: 'sign', intentId: 'withdrawal-intent-0001', publicKey: created.publicKey, message, toPublicKey: destination.toBase58(), lamports: 42 });
    const results = await Promise.all([client.execute(grant), client.execute(grant)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].signature.length, 64);
    await assert.rejects(() => client.execute({ ...grant, signature: Buffer.alloc(64).toString('base64') }));
    await assert.rejects(() => client.execute(authorize({ operation: 'sign', intentId: 'withdrawal-intent-0001', publicKey: created.publicKey, message, toPublicKey: destination.toBase58(), lamports: 43 })));
    await assert.rejects(() => client.execute(authorize({ operation: 'derive', tenantId: '43' })));
    await assert.rejects(() => client.execute(authorize({ operation: 'derive', expiresAt: 1 })));
    await assert.rejects(() => createUnixSignerClient({ socketPath, bearerToken: 'x'.repeat(64) }).execute(authorize({ operation: 'derive' })));
    const original = JSON.parse(Buffer.from(grant.payload, 'base64').toString());
    await assert.rejects(() => client.execute(authorize({ ...original, operation: 'derive', message: undefined, publicKey: undefined, lamports: undefined, toPublicKey: undefined, intentId: undefined })));
    await assert.rejects(() => client.execute(authorize({ ...original, nonce: randomUUID() })));
    const transferLamports = liveDevnet ? 1000000 : 42;
    const approvedTransfer = { ...baseContext, operation: 'sign', publicKey: created.publicKey,
      toPublicKey: destination.toBase58(), lamports: transferLamports, intentId: 'withdrawal-intent-0002' };
    await approve('transfer-approval-0002', approvedTransfer);
    await assert.rejects(() => requestAuthorization({ ...approvedTransfer, lamports: 43, message, approvalReference: 'transfer-approval-0002' }));
    fee = 5001;
    await assert.rejects(() => requestAuthorization({ ...approvedTransfer, message, approvalReference: 'transfer-approval-0002' }));
    fee = 5000;
    const remote = createRemoteWalletSigner({ signer: client, authorize: requestAuthorization });
    let financialFundingSignature;
    if (liveRpc) {
      const fundingRpc = process.env.DEVNET_FUNDING_RPC_URL ? devnetConnection(process.env.DEVNET_FUNDING_RPC_URL) : liveRpc;
      assert.equal(await fundingRpc.getGenesisHash(), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
      let fundingSignature;
      try { fundingSignature = process.env.DEVNET_FUNDING_WALLET
        ? await fundDisposableDevnetWallet({ rpc: liveRpc, recipient: created.publicKey })
        : await fundingRpc.requestAirdrop(new PublicKey(created.publicKey), 10000000); }
      catch (error) { throw new Error(String(error.message).includes('410') ? 'RPC_FAUCET_CLOSED' : 'DEVNET_FUNDING_UNAVAILABLE'); }
      const deadline = Date.now() + 60000;
      let funded = false;
      while (Date.now() < deadline) {
        const status = (await liveRpc.getSignatureStatuses([fundingSignature], { searchTransactionHistory: true })).value[0];
        if (status?.err) throw new Error('Disposable Devnet funding failed');
        if (['confirmed','finalized'].includes(status?.confirmationStatus)) { funded = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.equal(funded, true, 'Disposable Devnet funding must confirm before signing');
      financialFundingSignature = fundingSignature;
      console.log(JSON.stringify({ devnetFundingSignature: fundingSignature, publicKey: created.publicKey }));
    }
    const sent = await exerciseFinancialFlow({ db: appDb, liveRpc, source: created.publicKey, destination: destination.toBase58(),
      remote, approve, fundingSignature: financialFundingSignature, amountLamports: transferLamports });
    if (liveRpc) console.log(JSON.stringify({ devnetTransferSignature: sent.signature, from: created.publicKey, to: destination.toBase58(), amountLamports: String(transferLamports) }));
    // Quiesce all writers before the coordinated recovery checkpoint.
    await stop();
    await new Promise((resolve) => authorityServer.close(resolve));
    authorityServer = undefined;
    await appDb.end();
    await authorityDb.end();
    await authorityAdmin.end();
    const restored = await exerciseRecovery({ docker, pgName, vaultName, vaultContainers, rootToken, unsealKey,
      directory, socketDirectory, wait });
    address = restored.address;
    vaultName = restored.vaultName;
    appDb = restored.appDb;
    authorityDb = restored.authorityDb;
    authorityAdmin = restored.authorityAdmin;
    writeFileSync(join(directory, 'database'), `host=${socketDirectory} user=postgres dbname=signer_restored connect_timeout=3`, { mode: 0o600 });
    authorityServer = createAuthorityServer({ socketPath: authoritySocket, token: authorityToken,
      health: async () => { await authorityDb.query('SELECT 1'); },
      authorize: createIndependentAuthority({ db: authorityDb, privateKey: authority.privateKey, rpc: authorityRpc }) });
    authorityServer.listen(authoritySocket);
    await once(authorityServer, 'listening');
    // This socket belongs to the disposable child that has just exited.
    unlinkSync(socketPath);
    await start();
    if (Date.now() < original.expiresAt * 1000) assert.deepEqual(await client.execute(grant), results[0]);
    else await assert.rejects(() => client.execute(grant));
    for(const account of hierarchy) {
      const context={...createContext,operation:'derive',accountIndex:account.accountIndex};
      const reference=`hierarchy-restore:${rootId}:${account.accountIndex}`;
      await approve(reference,context);
      const restoredGrant=await requestAuthorization({...context,approvalReference:reference});
      if(account.accountIndex===1) await assert.rejects(()=>client.execute(restoredGrant));
      else assert.equal((await client.execute(restoredGrant)).publicKey,account.publicKey);
    }
    console.log(JSON.stringify({hdHierarchy:'passed',rootId,children:7,uniqueAddresses:7,
      indices:[0,1,2,3,4,5,6],firstAddressIsChildZero:true,identitiesPreservedAfterRestore:true,disabledChildRemainsDisabled:true}));
    if (!liveDevnet) await exerciseCrashAndConcurrency({ directory, socketDirectory, socketPath, token,
      authorize, identity: Object.fromEntries(Object.entries(original).filter(([key]) => !['version','nonce','expiresAt'].includes(key))), client, wait,
      async crash() { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; },
      async restart() { if (existsSync(socketPath)) unlinkSync(socketPath); await start(); },
      environment, requestAuthorization, approve });
    docker('exec', pgName, 'psql', '-U', 'postgres', '-d', 'signer_restored', '-v', 'ON_ERROR_STOP=1', '-c', "UPDATE signer_children SET active=false WHERE tenant_id='42' AND wallet_id='7' AND account_index=0");
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
    docker('exec', pgName, 'psql', '-U', 'postgres', '-d', 'signer_restored', '-v', 'ON_ERROR_STOP=1', '-c', "UPDATE signer_children SET active=true WHERE tenant_id='42' AND wallet_id='7' AND account_index=0");
    docker('stop', pgName);
    await assert.rejects(signerProbe);
    await assert.rejects(authorityProbe);
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
    docker('start', pgName);
    await wait(() => docker('exec', pgName, 'pg_isready', '-U', 'postgres').includes('accepting connections'));
    assert.equal((await client.execute(authorize({ operation: 'derive' }))).publicKey, created.publicKey);
    if (!liveDevnet && process.env.CUSTODY_TEST_LIMITS !== '1') {
      const isolatedName = `blackchin-isolation-${suffix}`;
      const isolationEnv = join(directory, 'isolation.env');
      writeFileSync(isolationEnv, `RUN_CUSTODY_OS_ISOLATION=1\nTEST_VAULT_ADDR=${address}\nTEST_VAULT_TOKEN=${restricted.auth.client_token}\nTEST_PUBLIC_KEY=${created.publicKey}\n`, { mode: 0o600 });
      try {
        const output = docker('run', '--name', isolatedName, '--network', 'host', '--memory', '256m', '--cpus', '0.5',
          '--mount', `type=bind,src=${process.cwd()},dst=${process.cwd()},readonly`,
          '--mount', `type=bind,src=${socketDirectory},dst=/pg`, '-w', process.cwd(),
          '--env-file', isolationEnv,
          'node:24-trixie-slim', 'node', 'test/tools/custody-isolation.mjs');
        console.log(output);
      } finally { try { docker('rm', '-f', '-v', isolatedName); } catch {} }
    }
    if (!liveDevnet) await exerciseVaultAgent({ directory, docker, vaultName, address, rootToken, unsealKey, wait,
      async derive() { assert.equal((await client.execute(authorize({ operation: 'derive' }))).publicKey, created.publicKey); } });
    if (!liveDevnet) await exerciseCustodyHttp({ db: appDb, socketDirectory, client, requestAuthorization, approve,
      keyProvider: createEnvKeyProvider({ ENCRYPTION_KEY: '9'.repeat(64) }) });
    if (!liveDevnet) await exerciseMigrationRehearsal({ db: appDb, socketDirectory,
      snapshot: legacySnapshot, converted, client, requestAuthorization, approve });
    if(!liveDevnet) await exerciseAuthorityRotation({client,requestAuthorization,approve,
      identity:Object.fromEntries(Object.entries(original).filter(([key])=>!['version','nonce','expiresAt'].includes(key))),
      issueGrant:authorize,db:authorityAdmin,
      async rotate(next) {
        await stop();
        await new Promise(resolve=>authorityServer.close(resolve));
        authorityServer=undefined;
        authority=next;
        authorityPublic=new PublicKey(next.publicKey.export({type:'spki',format:'der'}).subarray(-32)).toBase58();
        authorityServer=createAuthorityServer({socketPath:authoritySocket,token:authorityToken,
          health:async()=>{await authorityDb.query('SELECT 1');},
          authorize:createIndependentAuthority({db:authorityDb,privateKey:authority.privateKey,rpc:authorityRpc})});
        authorityServer.listen(authoritySocket);await once(authorityServer,'listening');
        if(existsSync(socketPath))unlinkSync(socketPath);
        await start();
      }});
    // Consumed approval cannot authorize a changed message after restore.
    await assert.rejects(() => requestAuthorization({ ...approvedTransfer, message, approvalReference: 'transfer-approval-0002' }));
    await assert.rejects(() => client.execute(authorize({ ...original, nonce: randomUUID(), expiresAt: Math.floor(Date.now()/1000)+90 })));
    assert.equal(await signerProbe(), true);
    assert.equal(await authorityProbe(), true);
    const { nonce, version, expiresAt, message: originalMessage, ...originalIdentity } = original;
    const expiringIdentity = { ...originalIdentity, intentId: 'expired-intent-recovery-0001' };
    const expiringGrant = authorize({ ...expiringIdentity, message: originalMessage, expiresAt: Math.floor(Date.now() / 1000) + 2 });
    const expiringResult = await client.execute(expiringGrant);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await assert.rejects(() => client.execute(expiringGrant));
    docker('stop', vaultName);
    await assert.rejects(signerProbe);
    assert.equal(await authorityProbe(), true);
    const expiredLookup = { ...expiringIdentity, operation: 'lookup-intent' };
    await approve('recover-expired-intent-0001', expiredLookup);
    assert.deepEqual(await client.execute(await requestAuthorization({ ...expiredLookup, message: originalMessage,
      approvalReference: 'recover-expired-intent-0001' })), expiringResult);
    const lookup = { ...originalIdentity, operation: 'lookup-intent' };
    await approve('recover-signed-intent-0001', lookup);
    const recovered = await client.execute(await requestAuthorization({ ...lookup, message: originalMessage, approvalReference: 'recover-signed-intent-0001' }));
    assert.deepEqual(recovered, results[0]);
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
    if (process.env.CUSTODY_TEST_LIMITS === '1') console.log(JSON.stringify({ resourceLimitsVerified: true,
      mainMemoryPeakBytes: Number(readFileSync('/sys/fs/cgroup/memory.peak', 'utf8').trim()),
      aggregateCpuQuota: 2, aggregateMemoryLimitMiB: 2432, scope: 'test runner, signers, PostgreSQL, Vault and Agent' }));
  } finally {
    await stop();
    if (authorityServer) await new Promise((resolve) => authorityServer.close(resolve));
    if (appDb && !appDb.ending) await appDb.end();
    if (authorityDb && !authorityDb.ending) await authorityDb.end();
    if (authorityAdmin && !authorityAdmin.ending) await authorityAdmin.end();
    try { docker('exec', pgName, 'chmod', '0777', '/var/run/postgresql'); } catch {}
    for (const name of [pgName, ...vaultContainers]) { try { docker('rm', '-f', '-v', name); } catch {} }
    rmSync(directory, { recursive: true, force: true });
  }
});
