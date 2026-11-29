import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, chownSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import pg from 'pg';

// Invoked only inside the dedicated disposable root test container. Production
// services do not run as root and never get access to the Docker socket.
if (process.env.RUN_CUSTODY_OS_ISOLATION === '1') {
  assert.equal(process.getuid(), 0);
  const root = mkdtempSync('/tmp/blackchin-identities-');
  const sourceRoot = new URL('../../src/infrastructure/security/', import.meta.url).href;
  const group = 2100;
  const roles = { signer: 1101, authority: 1102, api: 1103 };
  // Parent allows traversal; private role directories protect their contents.
  chownSync(root, 0, group);
  const { chmodSync } = await import('node:fs');
  chmodSync(root, 0o711);
  for (const [role, uid] of Object.entries(roles)) { const path = join(root, role); mkdirSync(path, { mode: 0o700 }); chownSync(path, uid, group); }
  const sockets = join(root, 'sockets');
  mkdirSync(sockets, { mode: 0o770 }); chownSync(sockets, roles.signer, group); chmodSync(sockets, 0o770);
  const put = (role, name, content) => { const path = join(root, role, name); writeFileSync(path, content, { mode: 0o600 }); chownSync(path, roles[role], group); return path; };
  const keys = generateKeyPairSync('ed25519');
  const authorityKey = put('authority', 'key.pem', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const signerToken = randomBytes(32).toString('hex');
  const authorityToken = randomBytes(32).toString('hex');
  const credentials = put('api', 'socket-tokens', JSON.stringify({ signerToken, authorityToken }));
  const signerTokenFile = put('signer', 'transport', signerToken);
  const vaultTokenFile = put('signer', 'vault', process.env.TEST_VAULT_TOKEN);
  const signerDbFile = put('signer', 'database', 'host=/pg user=postgres dbname=signer_restored connect_timeout=3');
  const authorityDbFile = put('authority', 'database', JSON.stringify({ host: '/pg', user: 'authority_runtime', database: 'authority_restored' }));
  const authTransport = put('authority', 'transport', authorityToken);
  const signerSocket = join(sockets, 'signer.sock');
  const authoritySocket = join(sockets, 'authority.sock');
  const context = { operation: 'derive', tenantId: '42', hdWalletId: '7', network: 'devnet', accountIndex: 0 };
  const admin = new pg.Pool({ host: '/pg', user: 'postgres', database: 'authority_restored' });
  const children = [];
  const launch = (role, command, args, env) => {
    const child = spawn(command, args, { uid: roles[role], gid: group, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.testDiagnostic = ''; child.stderr.on('data', chunk => { child.testDiagnostic += chunk; });
    children.push(child); return child;
  };
  const wait = async (check) => { const deadline = Date.now()+15000; while(Date.now()<deadline) { for(const child of children) { if(child.exitCode !== null || child.signalCode !== null) throw new Error('Isolated service exited: '+child.testDiagnostic); } if(await check()) return; await new Promise(r=>setTimeout(r,100)); } throw new Error('Isolation fixture did not start'); };
  try {
    await admin.query(`INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at)
      VALUES('os-isolation-derive-approval-0001',$1,5000,now()+interval '5 minutes')`, [context]);
    const authorityCode = `
      import { readFileSync } from 'node:fs'; import { createPrivateKey } from 'node:crypto'; import pg from 'pg';
      import { createAuthorityServer } from '${sourceRoot}authority-server.js';
      import { createIndependentAuthority } from '${sourceRoot}authority-service.js';
      const db=new pg.Pool(JSON.parse(readFileSync(process.env.DB,'utf8')));
      const authorize=createIndependentAuthority({db,privateKey:createPrivateKey(readFileSync(process.env.KEY)),rpc:{}});
      createAuthorityServer({socketPath:process.env.SOCKET,token:readFileSync(process.env.TOKEN,'utf8'),authorize}).listen(process.env.SOCKET);
    `;
    launch('authority', process.execPath, ['--input-type=module', '-e', authorityCode], { DB: authorityDbFile, KEY: authorityKey, TOKEN: authTransport, SOCKET: authoritySocket });
    const signer = launch('signer', resolve('nitro/signer-server/target/debug/blackchin-signer-server'), [], {
      SIGNER_SOCKET_PATH: signerSocket, SIGNER_TOKEN_FILE: signerTokenFile, SIGNER_DATABASE_CONFIG_FILE: signerDbFile,
      SIGNER_AUTHORITY_PUBLIC_KEY: new PublicKey(keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toBase58(),
      VAULT_ADDR: process.env.TEST_VAULT_ADDR, VAULT_SIGNER_TOKEN_FILE: vaultTokenFile });
    await wait(() => existsSync(signerSocket) && existsSync(authoritySocket));
    const apiCode = `
      import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import { createConnection } from 'node:net';
      import { createAuthorityClient } from '${sourceRoot}authority-client.js';
      import { createUnixSignerClient } from '${sourceRoot}unix-signer-client.js';
      for(const path of JSON.parse(process.env.FORBIDDEN)) assert.throws(()=>readFileSync(path),e=>e.code==='EACCES');
      const tokens=JSON.parse(readFileSync(process.env.CREDENTIALS,'utf8'));
      const authorize=createAuthorityClient({socketPath:process.env.AUTHORITY_SOCKET,token:tokens.authorityToken});
      const signer=createUnixSignerClient({socketPath:process.env.SIGNER_SOCKET,bearerToken:tokens.signerToken});
      const grant=await authorize({...JSON.parse(process.env.CONTEXT),approvalReference:'os-isolation-derive-approval-0001'});
      assert.equal((await signer.execute(grant)).publicKey,process.env.EXPECTED);
      await assert.rejects(()=>createUnixSignerClient({socketPath:process.env.SIGNER_SOCKET,bearerToken:'x'.repeat(64)}).execute(grant));
      console.log('isolated_api_probe_passed');
    `;
    const probe = launch('api', process.execPath, ['--input-type=module', '-e', apiCode], {
      FORBIDDEN: JSON.stringify([authorityKey, signerDbFile, vaultTokenFile, authorityDbFile, `/proc/${signer.pid}/environ`]),
      CREDENTIALS: credentials, CONTEXT: JSON.stringify(context), SIGNER_SOCKET: signerSocket, AUTHORITY_SOCKET: authoritySocket,
      EXPECTED: process.env.TEST_PUBLIC_KEY });
    let diagnostic = ''; probe.stderr.on('data', chunk => { diagnostic += chunk; });
    assert.equal((await once(probe, 'exit'))[0], 0, diagnostic);
    const outsider = spawn(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict'; import {createConnection} from 'node:net';
      await new Promise((resolve,reject)=>{const s=createConnection(process.env.SOCKET); s.on('connect',()=>reject(new Error('Unauthorized UID connected'))); s.on('error',e=>{try {assert.equal(e.code,'EACCES'); resolve();}catch(error){reject(error)}})});
    `], { uid: 1104, gid: 1104, env: { SOCKET: signerSocket }, stdio: ['ignore','pipe','pipe'] });
    children.push(outsider);
    assert.equal((await once(outsider, 'exit'))[0], 0);
    console.log(JSON.stringify({ osIsolation: 'passed', serviceUids: Object.values(roles), unrelatedUid: 1104,
      apiReadsSecrets: false, apiReadsSignerEnvironment: false, authorizedSocketFlow: true,
      unrelatedSocketDenied: true, wrongTokenDenied: true }));
  } finally {
    for (const child of children) { if (child.exitCode === null && child.signalCode === null) { const exited=once(child,'exit'); child.kill('SIGKILL'); await exited; } }
    await admin.end(); rmSync(root, { recursive: true, force: true });
  }
}
