import test from 'node:test';
import pg from 'pg';
import { runMigrations, loadMigrationFiles } from '../scripts/migrate.js';
import { createTenantWalletService } from '../src/core/tenant-wallets/tenant-wallet.service.js';
import { createEnvKeyProvider } from '../src/infrastructure/security/hd-envelope.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { createAuthorityServer } from '../src/infrastructure/security/authority-server.js';
import { createAuthorityClient } from '../src/infrastructure/security/authority-client.js';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { PublicKey, Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { sendSolWithSigner } from '../Solana/solTransfer.js';
import { createRemoteWalletSigner } from '../src/infrastructure/security/remote-wallet-signer.js';
import { createUnixSignerClient } from '../src/infrastructure/security/unix-signer-client.js';

const enabled = process.env.RUN_SIGNER_INTEGRATION === '1';
test('independent signer with disposable PostgreSQL, Vault, authority and Unix socket', { skip: !enabled, timeout: 300000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'blackchin-signer-'));
  const socketDirectory = join(directory, 'pg');
  mkdirSync(socketDirectory);
  chmodSync(socketDirectory, 0o777);
  const suffix = randomUUID();
  const pgName = `blackchin-pg-${suffix}`;
  const vaultName = `blackchin-vault-${suffix}`;
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const wait = async (check) => {
    for (let i = 0; i < 100; i++) {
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
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  };
  try {
    docker('run', '-d', '--name', pgName, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
      '--mount', `type=bind,src=${socketDirectory},dst=/var/run/postgresql`,
      'postgres:16', 'postgres', '-c', 'listen_addresses=', '-c', 'unix_socket_permissions=0777');
    await wait(() => docker('exec', pgName, 'cat', '/proc/1/comm') === 'postgres' && docker('exec', pgName, 'pg_isready', '-U', 'postgres').includes('accepting connections'));
    const schema = execFileSync('cat', ['nitro/signer-server/schema.sql']);
    execFileSync('docker', ['exec', '-i', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], { input: schema, stdio: ['pipe', 'pipe', 'pipe'] });
    const rootToken = randomBytes(32).toString('hex');
    docker('run', '-d', '--name', vaultName, '-p', '127.0.0.1::8200', 'hashicorp/vault:1.20',
      'server', '-dev', '-dev-listen-address=0.0.0.0:8200', `-dev-root-token-id=${rootToken}`);
    const port = docker('port', vaultName, '8200/tcp').split(':').at(-1);
    const address = `http://127.0.0.1:${port}`;
    await wait(async () => (await fetch(`${address}/v1/sys/health`)).ok);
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
    const authority = generateKeyPairSync('ed25519');
    docker('exec', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE authority_test');
    execFileSync('docker', ['exec', '-i', pgName, 'psql', '-U', 'postgres', '-d', 'authority_test', '-v', 'ON_ERROR_STOP=1'], {
      input: execFileSync('cat', ['nitro/signer-server/authority-schema.sql']), stdio: ['pipe', 'pipe', 'pipe']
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
    const authorityRpc = {
      async getGenesisHash() { return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; },
      async isBlockhashValid() { return { value: true }; },
      async getFeeForMessage() { return { value: fee }; }
    };
    authorityServer = createAuthorityServer({ socketPath: authoritySocket, token: authorityToken,
      authorize: createIndependentAuthority({ db: authorityDb, privateKey: authority.privateKey, rpc: authorityRpc }) });
    authorityServer.listen(authoritySocket);
    await once(authorityServer, 'listening');
    const requestAuthorization = createAuthorityClient({ socketPath: authoritySocket, token: authorityToken });
    const baseContext = { tenantId: '42', hdWalletId: '7', network: 'devnet', accountIndex: 0 };
    const authorityPublic = new PublicKey(authority.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toBase58();
    const socketPath = join(directory, 'signer.sock');
    const start = async () => {
      child = spawn(resolve('nitro/signer-server/target/debug/blackchin-signer-server'), [], { stdio: ['ignore', 'pipe', 'pipe'], env: {
        PATH: process.env.PATH, SIGNER_SOCKET_PATH: socketPath, SIGNER_TOKEN_FILE: join(directory, 'token'),
        SIGNER_DATABASE_CONFIG_FILE: join(directory, 'database'), SIGNER_AUTHORITY_PUBLIC_KEY: authorityPublic,
        VAULT_ADDR: address, VAULT_SIGNER_TOKEN_FILE: join(directory, 'vault')
      } });
      await wait(() => { if (child.exitCode !== null) throw new Error('signer exited'); return existsSync(socketPath); });
    };
    await start();
    const client = createUnixSignerClient({ socketPath, bearerToken: token });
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
    const wallets = createTenantWalletService({ db: appDb, network: 'devnet', keyProvider: createEnvKeyProvider({ ENCRYPTION_KEY: '9'.repeat(64) }),
      cipher: { encrypt() { throw new Error('Node must not encrypt root material'); }, decrypt() { throw new Error('Node must not decrypt root material'); } },
      remoteWalletCustody: { async execute(context) { return client.execute(await requestAuthorization(context)); } } });
    const reservedRoot = await wallets.createHdWallet({ tenantId: '42', label: 'Rust custody integration' });
    assert.equal(reservedRoot.wallet.status, 'provisioning');
    assert.equal(reservedRoot.recovery, null);
    const rootId = reservedRoot.wallet.id;
    const createContext = { operation: 'create', tenantId: '42', hdWalletId: rootId, network: 'devnet', accountIndex: 0 };
    await approve(reservedRoot.provisioning.approvalReference, createContext);
    const provisioned = await wallets.provisionHdWallet({ tenantId: '42', hdWalletId: rootId });
    assert.equal(provisioned.wallet.status, 'active');
    for (const accountIndex of [0,1]) await approve(`hd-wallet-derive:42:${rootId}:${accountIndex}`, { ...createContext, operation: 'derive', accountIndex });
    const children = await wallets.createAccounts('42', rootId, { count: 2 });
    assert.equal(children.accounts.length, 2);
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
    const destination = Keypair.generate().publicKey;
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
    const approvedTransfer = { ...baseContext, operation: 'sign', publicKey: created.publicKey,
      toPublicKey: destination.toBase58(), lamports: 42, intentId: 'withdrawal-intent-0002' };
    await approve('transfer-approval-0002', approvedTransfer);
    await assert.rejects(() => requestAuthorization({ ...approvedTransfer, lamports: 43, message, approvalReference: 'transfer-approval-0002' }));
    fee = 5001;
    await assert.rejects(() => requestAuthorization({ ...approvedTransfer, message, approvalReference: 'transfer-approval-0002' }));
    fee = 5000;
    const remote = createRemoteWalletSigner({ signer: client, authorize: requestAuthorization });
    let persisted;
    const sent = await sendSolWithSigner({
      fromPublicKey: created.publicKey, toPublicKey: destination.toBase58(), amountSol: '0.000000042',
      signMessage: remote.forWallet({ tenantId: '42', hdWalletId: '7', accountIndex: 0,
        publicKey: created.publicKey, network: 'devnet', toPublicKey: destination.toBase58(),
        amountLamports: '42', intentId: 'withdrawal-intent-0002', approvalReference: 'transfer-approval-0002' }),
      getKeypair: () => { throw new Error('Remote path must not load a private key'); },
      onSigned: async ({ signature }) => { persisted = signature; },
      rpcConnection: {
        async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 500 }; },
        async getFeeForMessage() { return 5000; }, async getBalance() { return 100000; },
        async sendRawTransaction(raw) { assert.ok(persisted); assert.ok(Transaction.from(raw).verifySignatures()); return persisted; },
        async getBlockHeight() { return 100; },
        async confirmTransaction() { return { context: { slot: 777 }, value: { err: null } }; }
      }
    });
    assert.equal(sent.signature, persisted);
    await stop();
    // This socket belongs to the disposable child that has just exited.
    unlinkSync(socketPath);
    await start();
    assert.deepEqual(await client.execute(grant), results[0]);
    docker('exec', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'UPDATE signer_children SET active=false');
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
    docker('exec', pgName, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'UPDATE signer_children SET active=true');
    docker('stop', pgName);
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
    docker('start', pgName);
    await wait(() => docker('exec', pgName, 'pg_isready', '-U', 'postgres').includes('accepting connections'));
    assert.equal((await client.execute(authorize({ operation: 'derive' }))).publicKey, created.publicKey);
    docker('stop', vaultName);
    await assert.rejects(() => client.execute(authorize({ operation: 'derive' })));
  } finally {
    await stop();
    if (authorityServer) await new Promise((resolve) => authorityServer.close(resolve));
    await appDb?.end();
    await authorityDb?.end();
    await authorityAdmin?.end();
    try { docker('exec', pgName, 'chmod', '0777', '/var/run/postgresql'); } catch {}
    for (const name of [pgName, vaultName]) { try { docker('rm', '-f', name); } catch {} }
    rmSync(directory, { recursive: true, force: true });
  }
});
