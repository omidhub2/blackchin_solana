import test from 'node:test';
import assert from 'node:assert/strict';
import { mainnetEnv } from './helpers/mainnet-env.js';
import { runMainnetPreflight } from '../scripts/mainnet-preflight.mjs';
import { trustedProxies } from '../src/api/trusted-proxies.js';
import { assertApplicationRuntimeRole, assertMainnetWalletIsolation } from '../src/infrastructure/security/application-runtime-role.js';
import { buildServer } from '../src/api/server.js';

test('configuration preflight never prints invalid URLs or credentials and rejects Devnet', async () => {
  const logs = [];
  assert.equal(await runMainnetPreflight({ env: mainnetEnv(), configOnly: true, report: line => logs.push(line) }), true);
  assert.equal(await runMainnetPreflight({ env: { ...mainnetEnv(), DATABASE_URL: 'secret-credential-value' },
    configOnly: true, report: line => logs.push(line) }), false);
  assert.equal(await runMainnetPreflight({ env: { SOLANA_NETWORK: 'devnet' }, configOnly: true, report: line => logs.push(line) }), false);
  assert.doesNotMatch(logs.join(''), /secret-credential-value|postgresql:|rpc\.example/);
});

test('runtime identity rejects DDL, ownership and migration writes independently', async () => {
  const valid = { direct_login: true, rolbypassrls: true, rolsuper: false, rolcreatedb: false,
    rolcreaterole: false, rolreplication: false, database_ddl: false, schema_ddl: false,
    owns_objects: false, owns_database: false, elevated_membership: false, migration_write: false };
  await assertApplicationRuntimeRole({ query: async () => ({ rows: [valid] }) });
  for (const key of Object.keys(valid)) {
    await assert.rejects(assertApplicationRuntimeRole({ query: async () => ({ rows: [{ ...valid, [key]: !valid[key] }] }) }), /DML-only/, key);
  }
});

test('Mainnet rejects legacy wallets and mixed network records even with valid runtime privileges', async () => {
  await assertMainnetWalletIsolation({ query: async () => ({ rows: [{ mixed: false }] }) });
  await assert.rejects(assertMainnetWalletIsolation({ query: async () => ({ rows: [{ mixed: true }] }) }), /isolated/);
  await assert.rejects(assertMainnetWalletIsolation({ query: async () => ({ rows: [] }) }), /isolated/);
});

test('trusted proxy configuration rejects universal trust and accepts explicit addresses', () => {
  assert.equal(trustedProxies(undefined), false);
  assert.deepEqual(trustedProxies('127.0.0.1/32, ::1/128'), ['127.0.0.1/32', '::1/128']);
  for (const value of ['true', '1', '0.0.0.0/0', '127.0.0.1/33', '::/0', '::1/129', '127.0.0.1,', 'localhost']) {
    assert.throws(() => trustedProxies(value), /allowlist/);
  }
});

test('operator readiness is authenticated and proxy headers are trusted only from the configured peer', async () => {
  const previousKey = process.env.API_ACCESS_KEY;
  const previousProxies = process.env.API_TRUSTED_PROXIES;
  process.env.API_ACCESS_KEY = 'test-only-platform-key-'.repeat(3);
  process.env.API_TRUSTED_PROXIES = '127.0.0.1/32';
  const app = buildServer({ logger: false, health: { ready: async () => ({ statusCode: 503, body: { ready: false } }) } });
  app.get('/test-client-address', (request) => ({ ip: request.ip }));
  try {
    assert.equal((await app.inject('/ops/ready')).statusCode, 401);
    const headers = { 'x-api-key': process.env.API_ACCESS_KEY, 'x-forwarded-for': '203.0.113.42' };
    const ready = await app.inject({ url: '/ops/ready', headers });
    assert.equal(ready.statusCode, 503);
    assert.equal(ready.headers['cache-control'], 'no-store');
    const trusted = await app.inject({ url: '/test-client-address', headers, remoteAddress: '127.0.0.1' });
    assert.equal(trusted.json().ip, '203.0.113.42');
    const untrusted = await app.inject({ url: '/test-client-address', headers, remoteAddress: '192.0.2.8' });
    assert.equal(untrusted.json().ip, '192.0.2.8');
  } finally {
    await app.close();
    if (previousKey === undefined) delete process.env.API_ACCESS_KEY; else process.env.API_ACCESS_KEY = previousKey;
    if (previousProxies === undefined) delete process.env.API_TRUSTED_PROXIES; else process.env.API_TRUSTED_PROXIES = previousProxies;
  }
});
