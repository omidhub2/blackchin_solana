import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { writeFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

// Disposable tests only. Loopback HTTP, a single unseal share and filesystem
// storage deliberately avoid dependencies on a deployed Vault cluster.
const CONFIG = JSON.stringify({ disable_mlock: true, storage: { file: { path: '/vault/file' } },
  listener: { tcp: { address: '0.0.0.0:8200', tls_disable: true } } });
const binaryDocker = (args, input) => execFileSync('docker', args, { input, maxBuffer: 32 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'pipe'] });
export async function startPersistentTestVault({ docker, name, wait, archive, unsealKey }) {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const hostPort = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  docker('create', '--name', name, ...(process.env.CUSTODY_TEST_RUN_ID ? ['--label', `blackchin.test.run=${process.env.CUSTODY_TEST_RUN_ID}`] : []), ...(process.env.CUSTODY_TEST_LIMITS === '1' ? ['--cpus', '0.4', '--memory', '512m'] : []), '-p', `127.0.0.1:${hostPort}:8200`, '-e', `VAULT_LOCAL_CONFIG=${CONFIG}`,
    'hashicorp/vault:1.20', 'server');
  if (archive) binaryDocker(['cp', '-', `${name}:/vault/file`], archive);
  docker('start', name);
  const address = `http://127.0.0.1:${docker('port', name, '8200/tcp').split(':').at(-1)}`;
  // A cold Vault image can take longer than the generic 20-second service wait.
  // Sealed/uninitialized responses are ready for the init/unseal steps below.
  try {
    await wait(async () => [200, 501, 503].includes(
      (await fetch(`${address}/v1/sys/health`, { signal: AbortSignal.timeout(2000) })).status
    ), 60000);
  } catch (cause) {
    // Docker sends Vault logs to stderr as well as stdout. The generic docker
    // helper returns stdout only, which previously hid the actual failure.
    const logs = spawnSync('docker', ['logs', '--tail', '60', name], {
      encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024
    });
    const state = spawnSync('docker', ['inspect', '--format',
      'status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}', name], {
      encoding: 'utf8', timeout: 5000, maxBuffer: 4096
    });
    const details = [state.stdout, state.stderr, logs.stdout, logs.stderr]
      .filter(Boolean).join('\n').slice(-16384);
    throw new Error('Persistent test Vault startup failed after 60s:\n' + details, { cause });
  }
  let rootToken;
  if (!archive) {
    const init = await fetch(`${address}/v1/sys/init`, { method: 'POST', body: JSON.stringify({ secret_shares: 1, secret_threshold: 1 }) });
    assert.equal(init.ok, true);
    const initialized = await init.json();
    rootToken = initialized.root_token;
    unsealKey = initialized.keys_base64[0];
  }
  const sealed = await (await fetch(`${address}/v1/sys/seal-status`)).json();
  assert.equal(sealed.sealed, true, 'Persistent Vault must require unsealing after start');
  const unsealed = await fetch(`${address}/v1/sys/unseal`, { method: 'POST', body: JSON.stringify({ key: unsealKey }) });
  assert.equal(unsealed.ok, true);
  assert.equal((await unsealed.json()).sealed, false);
  await wait(async () => (await fetch(`${address}/v1/sys/health`, { signal: AbortSignal.timeout(2000) })).ok);
  return { address, rootToken, unsealKey };
}

async function databaseDigest(pool) {
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
  const hash = createHash('sha256');
  for (const { tablename } of tables) {
    const quoted = `"${tablename.replaceAll('"', '""')}"`;
    const { rows } = await pool.query(`SELECT row_to_json(t)::text AS value FROM ${quoted} t ORDER BY row_to_json(t)::text`);
    hash.update(JSON.stringify([tablename, rows]));
  }
  return hash.digest('hex');
}

export async function exerciseRecovery({ docker, pgName, vaultName, vaultContainers, rootToken, unsealKey,
  directory, socketDirectory, wait }) {
  const databases = ['postgres', 'authority_test', 'app_test'];
  const digests = {};
  const bundle = { version: 1, databases: {} };
  for (const database of databases) {
    const pool = new pg.Pool({ host: socketDirectory, user: 'postgres', database });
    try { digests[database] = await databaseDigest(pool); } finally { await pool.end(); }
    bundle.databases[database] = binaryDocker(['exec', pgName, 'pg_dump', '-U', 'postgres', '-d', database, '-Fc']).toString('base64');
  }
  // Filesystem storage is copied only after Vault stops and writers quiesce.
  docker('stop', vaultName);
  bundle.vault = binaryDocker(['cp', `${vaultName}:/vault/file/.`, '-']).toString('base64');
  const key = randomBytes(32); // Recovery key is held separately in memory.
  const iv = randomBytes(12);
  const aad = Buffer.from('blackchin:disposable-recovery:v1');
  const plain = Buffer.from(JSON.stringify(bundle));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  plain.fill(0);
  const path = join(directory, 'recovery-checkpoint.enc');
  writeFileSync(path, encrypted, { mode: 0o600, flag: 'wx' });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const open = (bytes) => {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  };
  const tampered = Buffer.from(encrypted);
  tampered[20] ^= 1;
  assert.throws(() => open(tampered), 'Corrupted backup must be rejected');
  const decoded = open(readFileSync(path));
  const restored = JSON.parse(decoded);
  decoded.fill(0);
  key.fill(0);
  const restoredNames = ['signer_restored', 'authority_restored', 'app_restored'];
  for (const [index, source] of databases.entries()) {
    const target = restoredNames[index];
    docker('exec', pgName, 'createdb', '-U', 'postgres', target);
    binaryDocker(['exec', '-i', pgName, 'pg_restore', '-U', 'postgres', '-d', target, '--exit-on-error'], Buffer.from(restored.databases[source], 'base64'));
    const pool = new pg.Pool({ host: socketDirectory, user: 'postgres', database: target });
    try { assert.equal(await databaseDigest(pool), digests[source], `${source} rows must survive restore exactly`); }
    finally { await pool.end(); }
  }
  const cloneName = `${vaultName}-restored`;
  vaultContainers.push(cloneName);
  const clone = await startPersistentTestVault({ docker, name: cloneName, wait, archive: Buffer.from(restored.vault, 'base64'), unsealKey });
  const keyInfo = await fetch(`${clone.address}/v1/transit/keys/blackchin-envelope`, { headers: { 'X-Vault-Token': rootToken } });
  assert.equal(keyInfo.ok, true);
  assert.equal((await keyInfo.json()).data.latest_version, 2);
  const pools = {
    appDb: new pg.Pool({ host: socketDirectory, user: 'postgres', database: 'app_restored' }),
    authorityDb: new pg.Pool({ host: socketDirectory, user: 'authority_runtime', database: 'authority_restored' }),
    authorityAdmin: new pg.Pool({ host: socketDirectory, user: 'postgres', database: 'authority_restored' })
  };
  for (const pool of Object.values(pools)) pool.on('error', () => {});
  console.log(JSON.stringify({ recovery: 'passed', databases: 3, exactRowDigests: true, vaultKeyVersions: 2,
    corruptedBackupRejected: true, encryptedCheckpoint: true }));
  return { ...pools, address: clone.address, vaultName: cloneName };
}

