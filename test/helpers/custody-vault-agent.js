import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export async function exerciseVaultAgent({ directory, docker, vaultName, address, rootToken, unsealKey, wait, derive }) {
  const name = `${vaultName}-agent`;
  const sink = join(directory, 'vault');
  const original = readFileSync(sink, 'utf8');
  const api = async (path, body, token = rootToken) => {
    const response = await fetch(`${address}/v1/${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Vault-Token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.ok, true, `Vault test request ${path} failed`);
    return response.status === 204 ? {} : response.json();
  };
  try {
    await api('sys/auth/approle', { type: 'approle' });
    await api('sys/policies/acl/agent-test', { policy: 'path "transit/encrypt/blackchin-envelope" { capabilities=["update"] }\npath "transit/decrypt/blackchin-envelope" { capabilities=["update"] }\npath "auth/token/lookup-self" { capabilities=["read"] }\npath "auth/token/renew-self" { capabilities=["update"] }' });
    await api('auth/approle/role/signer-agent-test', { token_policies: ['agent-test'], token_period: '6s',
      token_no_default_policy: true, secret_id_ttl: '5m' });
    const role = await api('auth/approle/role/signer-agent-test/role-id');
    const secret = await api('auth/approle/role/signer-agent-test/secret-id', {});
    writeFileSync(join(directory, 'role-id'), role.data.role_id, { mode: 0o600 });
    writeFileSync(join(directory, 'secret-id'), secret.data.secret_id, { mode: 0o600 });
    writeFileSync(join(directory, 'agent.hcl'), `vault { address = "http://127.0.0.1:8200" }
auto_auth {
  method "approle" {
    config = { role_id_file_path = "/test/role-id", secret_id_file_path = "/test/secret-id", remove_secret_id_file_after_reading = false }
  }
  sink "file" { config = { path = "/test/vault", mode = 0600 } }
}`, { mode: 0o600 });
    const uid = execFileSync('id', ['-u'], { encoding: 'utf8' }).trim();
    const gid = execFileSync('id', ['-g'], { encoding: 'utf8' }).trim();
    docker('run', '-d', '--name', name, ...(process.env.CUSTODY_TEST_RUN_ID ? ['--label', `blackchin.test.run=${process.env.CUSTODY_TEST_RUN_ID}`] : []), ...(process.env.CUSTODY_TEST_LIMITS === '1' ? ['--cpus', '0.1', '--memory', '128m'] : []), '--network', `container:${vaultName}`, '--user', `${uid}:${gid}`,
      '--mount', `type=bind,src=${directory},dst=/test`, '--entrypoint', 'vault', 'hashicorp/vault:1.20',
      'agent', '-config=/test/agent.hcl');
    await wait(() => existsSync(sink) && readFileSync(sink, 'utf8') !== original);
    const first = readFileSync(sink, 'utf8').trim();
    assert.equal((await api('auth/token/lookup-self', undefined, first)).data.period, 6);
    await derive();
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 8500));
    assert.ok(Date.now() - started > 6000);
    assert.equal(readFileSync(sink, 'utf8').trim(), first);
    assert.ok((await api('auth/token/lookup-self', undefined, first)).data.ttl > 0, 'Agent must renew beyond original token TTL');
    await api('auth/token/revoke', { token: first });
    await wait(() => readFileSync(sink, 'utf8').trim() !== first);
    await derive();
    const replacement = readFileSync(sink, 'utf8').trim();
    assert.notEqual(replacement, first);
    docker('stop', name);
    await api('auth/token/revoke', { token: replacement });
    await assert.rejects(derive, 'Revoked token must fail closed');
    writeFileSync(sink, original, { mode: 0o600 });
    await derive();
    docker('stop', vaultName);
    await assert.rejects(derive, 'Stopped Vault must fail closed');
    docker('start', vaultName);
    await wait(async () => (await fetch(`${address}/v1/sys/health`, { signal: AbortSignal.timeout(2000) })).status === 503);
    await assert.rejects(derive, 'Sealed Vault must fail closed');
    await api('sys/unseal', { key: unsealKey });
    await derive();
    console.log(JSON.stringify({ vaultLifecycle: 'passed', periodicTokenSeconds: 6,
      renewalObserved: true, revokedTokenReauthenticated: true, signerReadsNewToken: true,
      stoppedAndSealedRejected: true, persistentRestart: true }));
  } finally {
    try { docker('rm', '-f', '-v', name); } catch {}
    writeFileSync(sink, original, { mode: 0o600 });
  }
}

