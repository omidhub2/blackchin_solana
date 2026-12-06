process.env.API_ACCESS_KEY = process.env.API_ACCESS_KEY || 'k'.repeat(40);

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { buildServer } from '../src/api/server.js';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';


function buildTenantTestServer(fake) {
  const tenantPool = {
    async connect() {
      return {
        async query() { return { rows: [], rowCount: 0 }; },
        release() {}
      };
    }
  };
  return buildServer({
    logger: false,
    services: fake.services,
    tenantPool,
    tenantContextSigner: createTenantContextSigner('a'.repeat(64)),
    createTenantServices: (tenantDb) => ({
      ...fake.services,
      deps: { ...fake.services.deps, db: tenantDb }
    })
  });
}

function makeCredentialDb({ tenantId = '41', scopes = ['wallets:read', 'wallets:write', 'addresses:write', 'deposits:read'] } = {}) {
  const apiKey = 'bc_live_test.secret-value';
  const secretHash = crypto.createHash('sha256').update(apiKey, 'utf8').digest();
  const db = {
    async query(sql) {
      if (String(sql).includes('INSERT INTO rate_limit_counters')) {
        return { rowCount: 1, rows: [{ hit_count: 1, window_ends_at: new Date(Date.now() + 60_000) }] };
      }
      if (String(sql).startsWith('SELECT')) {
        return { rowCount: 1, rows: [{
          credential_id: '1', tenant_id: tenantId, key_prefix: 'bc_live_test',
          secret_hash: secretHash, scopes, credential_status: 'active', expires_at: null,
          revoked_at: null, credential_created_at: new Date(), tenant_code: 'tenant-test',
          display_name: 'Tenant Test', tenant_status: 'active', metadata: {},
          tenant_created_at: new Date(), tenant_updated_at: new Date(), database_now: new Date()
        }] };
      }
      return { rowCount: 1, rows: [] };
    }
  };
  return { db, apiKey };
}

function makeServices({ tenantId = '41', scopes } = {}) {
  const credential = makeCredentialDb({ tenantId, scopes });
  const calls = [];
  const tenantWallets = {
    async createHdWallet(input) {
      calls.push(['createHdWallet', input]);
      return { wallet: { id: '901', network: 'devnet' }, recovery: { token: 'one-time' } };
    },
    async provisionHdWallet(input) { calls.push(['provisionHdWallet', input]); return {}; },
    async setAccountStatus(...args) { calls.push(['setAccountStatus', ...args]); return {}; },
    async getHdWallet(id, walletId) {
      calls.push(['getHdWallet', id, walletId]);
      return { id: String(walletId), tenantId: id };
    },
    async updateStatus(...args) { calls.push(['updateStatus', ...args]); return {}; },
    async consumeRecoveryPhrase(input) { calls.push(['consumeRecoveryPhrase', input]); return {}; },
    async listAccounts(...args) { calls.push(['listAccounts', ...args]); return {}; },
    async createAccounts(...args) { calls.push(['createAccounts', ...args]); return {}; },
    async getAccountAtIndex(...args) { calls.push(['getAccountAtIndex', ...args]); return {}; }
  };
  const deposits = {
    async getMonitoringForTenant(...args) { calls.push(['getMonitoringForTenant', ...args]); return []; },
    async listForTenant(...args) { calls.push(['listForTenant', ...args]); return []; },
    async getForTenant(...args) { calls.push(['getForTenant', ...args]); return { signature: args[1], tenantId: args[0] }; }
  };
  const hotWallets = {
    async list(...args) { calls.push(['listHotWallets', ...args]); return []; },
    async register(input) { calls.push(['registerHotWallet', input]); return { id: '7', ...input, network: 'devnet' }; },
    async freeze(...args) { calls.push(['freezeHotWallet', ...args]); return { publicKey: args[1], network: 'devnet', freezeReason: args[2] }; },
    async unfreeze(...args) { calls.push(['unfreezeHotWallet', ...args]); return { publicKey: args[1], network: 'devnet' }; }
  };
  const balances = {
    async getHdWalletBalance(...args) { calls.push(['getHdWalletBalance', ...args]); return {}; },
    async getWalletBalance(...args) { calls.push(['getWalletBalance', ...args]); return {}; }
  };
  return {
    calls,
    apiKey: credential.apiKey,
    services: { deps: { db: credential.db }, tenantWallets, deposits, hotWallets, balances }
  };
}

test('tenant wallet API authenticates with tenant key without sending the legacy global key', async () => {
  const fake = makeServices();
  const app = buildTenantTestServer(fake);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tenant/hd-wallets',
      headers: { 'x-api-key': fake.apiKey }, payload: { label: 'vault' }
    });
    assert.equal(response.statusCode, 201);
    assert.equal(fake.calls[0][0], 'createHdWallet');
    assert.equal(fake.calls[0][1].tenantId, '41');
    assert.equal(response.headers['cache-control'], 'no-store');
  } finally {
    await app.close();
  }
});

test('tenant wallet API rejects missing credentials and insufficient scopes', async () => {
  const fake = makeServices({ scopes: ['wallets:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const missing = await app.inject({ method: 'GET', url: '/api/v1/tenant/hd-wallets/901' });
    assert.equal(missing.statusCode, 401);

    const forbidden = await app.inject({
      method: 'POST', url: '/api/v1/tenant/hd-wallets',
      headers: { 'x-api-key': fake.apiKey }, payload: {}
    });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(forbidden.json().error, 'INSUFFICIENT_SCOPE');
    assert.equal(fake.calls.length, 0);
  } finally {
    await app.close();
  }
});

test('tenant wallet lookup always receives the authenticated tenant id', async () => {
  const fake = makeServices({ tenantId: '77' });
  const app = buildTenantTestServer(fake);
  try {
    const response = await app.inject({
      method: 'GET', url: '/api/v1/tenant/hd-wallets/901',
      headers: { 'x-api-key': fake.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(fake.calls[0], ['getHdWallet', '77', 901]);
  } finally {
    await app.close();
  }
});

test('tenant deposit history is scoped to the authenticated tenant', async () => {
  const fake = makeServices({ tenantId: '88', scopes: ['deposits:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const response = await app.inject({
      method: 'GET', url: '/api/v1/tenant/deposits?limit=10&offset=5',
      headers: { 'x-api-key': fake.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(fake.calls[0], ['listForTenant', '88', { limit: 10, offset: 5 }]);
  } finally {
    await app.close();
  }
});

test('tenant deposit detail lookup cannot omit authenticated tenant scope', async () => {
  const fake = makeServices({ tenantId: '99', scopes: ['deposits:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const signature = '5'.repeat(88);
    const response = await app.inject({
      method: 'GET', url: `/api/v1/tenant/deposits/${signature}`,
      headers: { 'x-api-key': fake.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(fake.calls[0], ['getForTenant', '99', signature]);
  } finally {
    await app.close();
  }
});

test('tenant deposit monitoring is scoped to the authenticated tenant', async () => {
  const fake = makeServices({ tenantId: '123', scopes: ['deposits:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const response = await app.inject({
      method: 'GET', url: '/api/v1/tenant/monitoring/deposits',
      headers: { 'x-api-key': fake.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(fake.calls[0], ['getMonitoringForTenant', '123']);
  } finally {
    await app.close();
  }
});

test('tenant hot-wallet management is tenant-scoped and requires its dedicated scope', async () => {
  const fake = makeServices({ tenantId: '123', scopes: ['hot-wallets:manage', 'wallets:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const publicKey = '11111111111111111111111111111111';
    const created = await app.inject({ method: 'POST', url: '/api/v1/tenant/hot-wallets',
      headers: { 'x-api-key': fake.apiKey }, payload: { publicKey, label: 'treasury', maxSingleLamports: '20000000' } });
    assert.equal(created.statusCode, 201);
    assert.deepEqual(fake.calls[0], ['registerHotWallet', {
      tenantId: '123', publicKey, label: 'treasury', maxSingleLamports: '20000000', createdBy: 'tenant_credential:1'
    }]);
    const frozen = await app.inject({ method: 'POST', url: `/api/v1/tenant/hot-wallets/${publicKey}/freeze`,
      headers: { 'x-api-key': fake.apiKey }, payload: { reason: 'incident response' } });
    assert.equal(frozen.statusCode, 200);
    assert.deepEqual(fake.calls[1], ['freezeHotWallet', '123', publicKey, 'incident response']);
    const listed = await app.inject({ method: 'GET', url: '/api/v1/tenant/hot-wallets',
      headers: { 'x-api-key': fake.apiKey } });
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(fake.calls[2], ['listHotWallets', '123', { limit: 20, offset: 0 }]);
  } finally { await app.close(); }
});

test('tenant balance API only exposes the authenticated tenant wallet services', async () => {
  const fake = makeServices({ tenantId: '42', scopes: ['wallets:read'] });
  const app = buildTenantTestServer(fake);
  try {
    const root = await app.inject({ method: 'GET', url: '/api/v1/tenant/hd-wallets/901/balance',
      headers: { 'x-api-key': fake.apiKey } });
    const account = await app.inject({ method: 'GET',
      url: '/api/v1/tenant/wallets/11111111111111111111111111111111/balance',
      headers: { 'x-api-key': fake.apiKey } });
    assert.equal(root.statusCode, 200);
    assert.equal(account.statusCode, 200);
    assert.deepEqual(fake.calls, [['getHdWalletBalance', 901], ['getWalletBalance', '11111111111111111111111111111111']]);
  } finally { await app.close(); }
});

test('remote provisioning uses authenticated tenant identity and validates recovery confirmation', async () => {
  const fake = makeServices();
  const app = await buildTenantTestServer(fake);
  try {
    const result = await app.inject({ method: 'POST', url: '/api/v1/tenant/hd-wallets/901/provision',
      headers: { 'x-api-key': fake.apiKey }, payload: { recoverExisting: true } });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(fake.calls.at(-1), ['provisionHdWallet', { tenantId: '41', hdWalletId: 901, recoverExisting: true }]);
    const invalid = await app.inject({ method: 'POST', url: '/api/v1/tenant/hd-wallets/901/provision',
      headers: { 'x-api-key': fake.apiKey }, payload: { recoverExisting: 'yes' } });
    assert.equal(invalid.statusCode, 400);
  } finally { await app.close(); }
});
