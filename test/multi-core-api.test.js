process.env.API_ACCESS_KEY ||= 'fixture-api-key-'.repeat(4);
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildServer } from '../src/api/server.js';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';
import { createWalwelApp } from '../apps/walwel/server/app.mjs';
import { assertLegacyNetworkSelection, networkCatalog } from '../src/core/networks/catalog.js';

const tenantKey = 'bc_live_multi.fixture-secret';
function harness({ role = 'admin', second = true, scopes = ['wallets:read', 'wallets:write'] } = {}) {
  const queries = [], calls = [];
  const db = { async query(sql) {
    queries.push(String(sql));
    if (sql.includes('rate_limit_counters')) return { rows: [{ hit_count: 1, window_ends_at: new Date(Date.now() + 60000) }], rowCount: 1 };
    if (sql.includes('tenant_api_credentials')) return { rows: [{ credential_id: '1', tenant_id: '41',
      secret_hash: createHash('sha256').update(tenantKey).digest(), key_prefix: 'bc_live_multi', scopes,
      credential_status: 'active', expires_at: null, revoked_at: null, tenant_status: 'active', tenant_code: 'fixture',
      database_now: new Date(), tenant_created_at: new Date(), credential_created_at: new Date() }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  } };
  const services = { deps: { network: 'mainnet-beta', db },
    tenantWallets: { async createHdWallet(input) { calls.push(input); return { wallet: { id: '1' } }; } },
    dashboardAuth: {
      async authenticate(token) { return token === 'session' ? { sessionId: 'session', expiresAt: new Date(Date.now() + 60000),
        user: { id: '1', email: second ? 'second@example.com' : 'first@example.com', role, status: 'active' } } : null; },
      verifyCsrf(_session, token) { return token === 'csrf'; }
    }
  };
  const app = buildServer({ services, logger: false, tenantPool: { async connect() { return { async query() { return { rows: [], rowCount: 0 }; }, release() {} }; } },
    tenantContextSigner: createTenantContextSigner('a'.repeat(64)), createTenantServices: tenantDb => ({ ...services, deps: { ...services.deps, db: tenantDb } }) });
  return { app, queries, calls };
}
const dashboardHeaders = { cookie: 'bc_dashboard_session=session', 'x-csrf-token': 'csrf' };

test('network metadata is authenticated, tenant-scoped, read-only and available without migration', async () => {
  const h = harness();
  try {
    assert.equal((await h.app.inject('/api/v1/tenant/networks')).statusCode, 401);
    const result = await h.app.inject({ url: '/api/v1/tenant/networks', headers: { 'x-api-key': tenantKey } });
    assert.equal(result.statusCode, 200);
    assert.equal(result.json().currentNetworkId, 'solana-mainnet');
    assert.equal(result.json().items.find(row => row.id === 'bitcoin-mainnet').runtimeAvailable, false);
    assert.equal(h.queries.some(sql => sql.includes('network_profile')), false);
    assert.equal((await h.app.inject('/api/v1/dashboard/networks')).statusCode, 401);
    const dashboard = await h.app.inject({ url: '/api/v1/dashboard/networks', headers: dashboardHeaders });
    assert.equal(dashboard.statusCode, 200);
    assert.equal(dashboard.json().profileDraftsEnabled, false);
    const draft = await h.app.inject({ url: '/api/v1/dashboard/networks/bsc-mainnet/profile', headers: dashboardHeaders });
    assert.equal(draft.statusCode, 200);
    assert.equal(draft.json().editable, false);
    assert.equal(h.queries.some(sql => sql.includes('network_profile')), false);
  } finally { await h.app.close(); }
});

test('explicit unsupported network cannot execute a legacy Solana tenant mutation', async () => {
  const h = harness();
  try {
    for (const extra of [{ url: '/api/v1/tenant/hd-wallets?networkId=bsc-mainnet' },
      { url: '/api/v1/tenant/hd-wallets', headers: { 'x-network-id': 'bitcoin-mainnet' } }]) {
      const response = await h.app.inject({ method: 'POST', payload: { label: 'Blocked' }, ...extra,
        headers: { 'x-api-key': tenantKey, ...extra.headers } });
      assert.equal(response.statusCode, 409);
      assert.equal(response.json().error, 'NETWORK_EXECUTION_UNAVAILABLE');
    }
    assert.equal(h.calls.length, 0);
    const legacy = await h.app.inject({ method: 'POST', url: '/api/v1/tenant/hd-wallets', headers: { 'x-api-key': tenantKey }, payload: { label: 'Original flow' } });
    assert.equal(legacy.statusCode, 201);
    assert.equal(h.calls[0].tenantId, '41');
  } finally { await h.app.close(); }
});

test('draft edits require CSRF, designated second administrator, opt-in and protect active Solana', async () => {
  const before = { flag: process.env.MULTI_CORE_PROFILE_DRAFTS_ENABLED, second: process.env.DASHBOARD_SECOND_APPROVER_EMAIL };
  process.env.DASHBOARD_SECOND_APPROVER_EMAIL = 'second@example.com';
  const request = { method: 'PATCH', url: '/api/v1/dashboard/networks/bsc-mainnet/profile', payload: { expectedVersion: 0, profile: {} } };
  try {
    for (const options of [{ role: 'operator' }, { second: false }, {}]) {
      const h = harness(options);
      try {
        delete process.env.MULTI_CORE_PROFILE_DRAFTS_ENABLED;
        const response = await h.app.inject({ ...request, headers: dashboardHeaders });
        assert.equal(response.statusCode, options.role || options.second === false ? 403 : 409);
        assert.equal(h.queries.some(sql => sql.includes('network_profile')), false);
        assert.equal((await h.app.inject({ ...request, headers: { cookie: dashboardHeaders.cookie } })).statusCode, 403);
        process.env.MULTI_CORE_PROFILE_DRAFTS_ENABLED = 'true';
        const protectedResponse = await h.app.inject({ ...request, url: '/api/v1/dashboard/networks/solana-mainnet/profile', headers: dashboardHeaders });
        if (!options.role && options.second !== false) assert.equal(protectedResponse.json().error, 'LEGACY_RUNTIME_CONFIG_PROTECTED');
      } finally { await h.app.close(); }
    }
  } finally {
    for (const [key, value] of [['MULTI_CORE_PROFILE_DRAFTS_ENABLED', before.flag], ['DASHBOARD_SECOND_APPROVER_EMAIL', before.second]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('Walwel explicit network guards reject fallback before setup or signing; legacy calls still work', async () => {
  let created = 0;
  const wallets = { networkCatalog: () => networkCatalog('mainnet-beta'),
    assertNetworkSelection: id => assertLegacyNetworkSelection(id, 'mainnet-beta'),
    async createRoot() { created++; return { rootId: 'saved' }; } };
  const app = createWalwelApp({ origin: 'https://wallet.example',
    db: { async query() { return { rows: [{ count: 1 }] }; } },
    auth: { async authenticate(token) { return token === 'session' ? { id: 'user', status: 'active', mfa_verified: true } : null; }, csrf: () => true }, wallets });
  try {
    assert.equal((await app.inject('/api/walwel/networks')).statusCode, 401);
    const headers = { origin: 'https://wallet.example', cookie: '__Host-walwel-session=session' };
    const bad = await app.inject({ method: 'POST', url: '/api/walwel/wallets', headers, payload: { networkId: 'bsc-mainnet' } });
    assert.equal(bad.statusCode, 409);
    assert.equal(created, 0);
    const mismatched = await app.inject({ method: 'POST', url: '/api/walwel/wallets?networkId=solana-devnet', headers, payload: { networkId: 'solana-mainnet' } });
    assert.equal(mismatched.statusCode, 409);
    for (const body of [{}, { networkId: 'solana-mainnet' }]) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/walwel/wallets', headers, payload: body })).statusCode, 200);
    }
    assert.equal(created, 2);
  } finally { await app.close(); }
});
