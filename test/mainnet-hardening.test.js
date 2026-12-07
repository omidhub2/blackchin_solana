import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { pinnedHttpsRequest } from '../src/infrastructure/webhooks/pinned-https.js';
import { decodeTotpSecret, verifyTotp, totpCode } from '../src/infrastructure/security/totp.js';
import { assertMainnetRuntime, assertCustodyNetwork, CUSTODY_GENESIS } from '../src/infrastructure/security/custody-network.js';
import { mainnetEnv } from './helpers/mainnet-env.js';

test('TOTP matches RFC 6238 SHA1 vector, rejects changed codes and accepts clock skew', () => {
  const secret = decodeTotpSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totpCode(secret, 1), '287082');
  assert.equal(verifyTotp(secret, '287082', 59000), 1);
  assert.equal(verifyTotp(secret, '287082', 61000), 1);
  assert.equal(verifyTotp(secret, '287082', 121000), null);
  assert.equal(verifyTotp(secret, '287083', 59000), null);
  assert.throws(() => decodeTotpSecret('not-base32'));
});
test('Mainnet activation rejects local signing and incomplete security configuration', () => {
  assert.throws(() => assertCustodyNetwork('mainnet-beta', {}), /activation/);
  const env = { SOLANA_NETWORK: 'mainnet-beta', MAINNET_CUSTODY_ENABLED: 'true', NODE_ENV: 'production',
    WALLET_SIGNING_MODE: 'remote', DASHBOARD_REQUIRE_MFA: 'true', DEPOSIT_SCANNER_ENABLED: 'true',
    DEPOSIT_RECONCILIATION_ENABLED: 'true', WITHDRAWAL_RECONCILIATION_ENABLED: 'true', WEBHOOK_DELIVERY_ENABLED: 'true',
    SOLANA_EXPECTED_GENESIS_HASH: CUSTODY_GENESIS['mainnet-beta'], SOLANA_RPC_URL: 'https://rpc.example.com',
    ...mainnetEnv() };
  assert.doesNotThrow(() => assertMainnetRuntime(env));
  for (const field of ['MAINNET_CUSTODY_ENABLED','WALLET_SIGNING_MODE','DASHBOARD_REQUIRE_MFA','WITHDRAWAL_RECONCILIATION_ENABLED','SOLANA_EXPECTED_GENESIS_HASH']) {
    assert.throws(() => assertMainnetRuntime({ ...env, [field]: 'wrong' }), field);
  }
});

test('Mainnet rejects mixed databases, shared identities, unsafe sockets and unqualified sweeping', () => {
  const env = mainnetEnv();
  for (const [key, value] of [
    ['DATABASE_URL', 'not-a-url-with-a-secret'],
    ['TENANT_DATABASE_URL', env.TENANT_DATABASE_URL.replace('/mainnet?', '/devnet?')],
    ['TENANT_DATABASE_URL', env.DATABASE_URL],
    ['DATABASE_URL', env.DATABASE_URL.replace('verify-full', 'require')],
    ['SIGNER_SOCKET_PATH', 'relative.sock'],
    ['AUTHORITY_SOCKET_PATH', env.SIGNER_SOCKET_PATH],
    ['SIGNER_TRANSPORT_TOKEN', 'REPLACE_WITH_A_LONG_RANDOM_SECRET'],
    ['AUTHORITY_TRANSPORT_TOKEN', env.SIGNER_TRANSPORT_TOKEN],
    ['ENCRYPTION_KEY', env.TENANT_CONTEXT_HMAC_KEY],
    ['SOLANA_RPC_URL', 'https://user:secret@rpc.example.com'],
    ['SOLANA_RPC_URL', 'bad-url-secret'],
    ['HEALTH_RPC_REQUIRED', 'false'], ['API_HOST', '0.0.0.0'],
    ['DEPOSIT_SCANNER_SCOPE', 'tenant:1'],
    ['SWEEPER_ENABLED', 'true'], ['SWEEPER_EXECUTION_ENABLED', 'true'], ['SWEEPER_MAINNET_EXECUTION_ENABLED', 'true']
  ]) {
    assert.throws(() => assertMainnetRuntime({ ...env, [key]: value }), error => {
      assert.doesNotMatch(error.message, /not-a-url-with-a-secret|bad-url-secret|user:secret/);
      return true;
    }, key);
  }
});
test('HTTPS connection is pinned to validated DNS answers while retaining hostname and TLS verification', async () => {
  let sent;
  const response = await pinnedHttpsRequest('https://hooks.example.com/event', { method:'POST', body:'{}', signal: AbortSignal.timeout(1000) }, {
    validate: async () => ({ ok: true, url: new URL('https://hooks.example.com/event'), addresses: ['93.184.216.34'] }),
    request(url, options, callback) {
      assert.equal(url.hostname, 'hooks.example.com');
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.agent, false);
      options.lookup('hooks.example.com', { all:true }, (error, addresses) => {
        assert.equal(error, null); assert.deepEqual(addresses, [{address:'93.184.216.34',family:4}]);
      });
      const req = new EventEmitter();
      req.end = body => { sent=body; callback({ statusCode:204, destroy(){} }); };
      return req;
    }
  });
  assert.equal(response.status,204); assert.equal(sent,'{}');
});
test('blocked DNS destination never reaches transport, and slow DNS obeys cancellation', async () => {
  const neverConnect = () => { throw new Error('must not connect'); };
  await assert.rejects(pinnedHttpsRequest('https://hooks.example.com', {}, {
    validate: async () => ({ok:false}), request:neverConnect
  }), /rejected/);
  const controller = new AbortController();
  const result = pinnedHttpsRequest('https://hooks.example.com', {signal:controller.signal}, {
    validate: () => new Promise(() => {}), request:neverConnect
  });
  controller.abort(new Error('cancelled'));
  await assert.rejects(result, /cancelled/);
});


test('DNS policy rejects dotted IPv4-mapped private IPv6 answers', async () => {
  const { isBlockedAddress, validateWebhookDestination } = await import('../src/infrastructure/security/ssrf-guard.js');
  for (const address of ['::ffff:127.0.0.1','::ffff:10.0.0.1','::ffff:169.254.169.254','0:0:0:0:0:ffff:192.168.1.1']) {
    assert.equal(isBlockedAddress(address),true,address);
    const result=await validateWebhookDestination('https://hooks.example.com',{lookup:async()=>[{address}]});
    assert.equal(result.ok,false,address);
  }
  assert.equal(isBlockedAddress('::ffff:93.184.216.34'),false);
});
