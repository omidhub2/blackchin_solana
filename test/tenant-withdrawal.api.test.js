process.env.API_ACCESS_KEY = process.env.API_ACCESS_KEY || 'k'.repeat(40);

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import { buildServer } from '../src/api/server.js';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';
import { assertRecipientFunding } from '../src/core/withdrawals/recipient-funding.js';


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

function harness(scopes = ['withdrawals:estimate', 'withdrawals:submit']) {
  const apiKey = 'bc_live_tenantwithdraw.secret';
  const secretHash = crypto.createHash('sha256').update(apiKey).digest();
  const calls = [];
  const db = {
    async query(sql) {
      if (String(sql).toLowerCase().includes('rate_limit_counters')) return { rowCount: 1, rows: [{ hit_count: '1', window_ends_at: new Date(Date.now() + 60_000).toISOString() }] };
      if (String(sql).startsWith('SELECT')) return {
        rowCount: 1,
        rows: [{
          credential_id: '1', tenant_id: '42', key_prefix: 'bc_live_tenantwithdraw',
          secret_hash: secretHash, scopes, credential_status: 'active', expires_at: null,
          revoked_at: null, credential_created_at: new Date(), tenant_code: 'tenant-42',
          display_name: 'Tenant 42', tenant_status: 'active', metadata: {},
          tenant_created_at: new Date(), tenant_updated_at: new Date(), database_now: new Date()
        }]
      };
      return { rows: [], rowCount: 1 };
    }
  };
  const tenantWithdrawals = {
    async estimate(input) { calls.push(['estimate', input]); return { network: 'devnet', sufficientBalance: true }; },
    async submit(input) { calls.push(['submit', input]); return { sent: true, signature: 'sig', replayed: false }; },
    async list(input) { calls.push(['list', input]); return { items: [], ...input }; },
    async get(input) { calls.push(['get', input]); return { status: 'processing', ...input }; }
  };
  const tenantWithdrawalPolicy = {
    async issueApproval(input) {
      calls.push(['approval', input]);
      return { ...input, status: 'approved', replayed: false };
    }
  };
  return { apiKey, calls, services: { deps: { db, network: 'devnet' }, tenantWithdrawals, tenantWithdrawalPolicy } };
}

const sender = Keypair.generate().publicKey.toBase58();
const recipient = Keypair.generate().publicKey.toBase58();

test('funding warnings include actionable public minimums across approval, estimate and submit endpoints', async () => {
  for (const path of ['withdrawal-approvals', 'withdrawals/estimate', 'withdrawals']) {
    const h = harness(['withdrawals:submit', 'withdrawals:approve', 'withdrawals:estimate']);
    const validate = async () => assertRecipientFunding({ rpc: { getBalance: async () => ({ lamports: '0', network: 'devnet' }) },
      network: 'devnet', toPublicKey: recipient, amountLamports: '100000' });
    h.services.tenantWithdrawalPolicy.issueApproval = validate;
    h.services.tenantWithdrawals.estimate = validate;
    h.services.tenantWithdrawals.submit = validate;
    const app = buildTenantTestServer(h);
    try {
      const payload = { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.0001',
        ...(path === 'withdrawals/estimate' ? {} : { approvalReference: 'funding-warning-reference' }) };
      const response = await app.inject({ method: 'POST', url: '/api/v1/tenant/' + path,
        headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'funding-warning-request-001' }, payload });
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error, 'RECIPIENT_INITIAL_FUNDING_REQUIRED');
      assert.equal(response.json().details.recipientBalanceSol, '0');
      assert.equal(response.json().details.minimumTransferSol, '0.001');
      assert.equal(response.json().details.minimumTransferLamports, '1000000');
    } finally { await app.close(); }
  }
});

test('approval defaults to 15 minutes and a queued withdrawal returns 202 for server-owned execution', async () => {
  const h = harness(['withdrawals:submit', 'withdrawals:approve']);
  h.services.tenantWithdrawals.submit = async input => ({ idempotencyKey: input.idempotencyKey,
    status: 'processing', workflowStage: 'awaiting_authority', signature: null, requiresAuthorityApproval: true });
  const app = buildTenantTestServer(h);
  try {
    const payload = { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.0001', approvalReference: 'queued-approval-reference' };
    const start = Date.now();
    const approval = await app.inject({ method: 'POST', url: '/api/v1/tenant/withdrawal-approvals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'queued-approval-issuer-event' }, payload });
    assert.equal(approval.statusCode, 201);
    const issued = h.calls.find(([kind]) => kind === 'approval')[1];
    const remaining = issued.expiresAt.getTime() - start;
    assert.ok(remaining >= 899000 && remaining <= 901000);
    const response = await app.inject({ method: 'POST', url: '/api/v1/tenant/withdrawals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'queued-withdrawal-key-001' }, payload });
    assert.equal(response.statusCode, 202);
    assert.equal(response.json().workflowStage, 'awaiting_authority');
  } finally { await app.close(); }
});

test('partner approval issuance requires its separate scope and is bound to authenticated tenant credential', async () => {
  const h = harness(['withdrawals:submit', 'withdrawals:approve']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/tenant/withdrawal-approvals',
      headers: {
        'x-api-key': h.apiKey,
        'idempotency-key': 'partner-approval-key-001'
      },
      payload: {
        fromPublicKey: sender,
        toPublicKey: recipient,
        amountSol: '0.25',
        approvalReference: 'partner-approval-001',
        expiresInSeconds: 300
      }
    });
    assert.equal(response.statusCode, 201);
    const issued = h.calls.find(([kind]) => kind === 'approval');
    assert.equal(issued[1].tenantId, '42');
    assert.equal(issued[1].credentialId, '1');
    assert.equal(issued[1].amountLamports, '250000000');
    assert.equal(issued[1].network, 'devnet');
    assert.equal(issued[1].issuer, 'tenant_credential:1');
    assert.equal(issued[1].issuerEventId, 'partner-approval-key-001');
    assert.equal(issued[1].requireApprovalScope, true);
    assert.match(issued[1].requestHash, /^[a-f0-9]{64}$/);
  } finally { await app.close(); }
});

test('partner approval issuance is forbidden without withdrawals:submit scope', async () => {
  const h = harness(['withdrawals:approve']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/tenant/withdrawal-approvals',
      headers: {
        'x-api-key': h.apiKey,
        'idempotency-key': 'partner-approval-key-001'
      },
      payload: {
        fromPublicKey: sender,
        toPublicKey: recipient,
        amountSol: '0.25',
        approvalReference: 'partner-approval-001'
      }
    });
    assert.equal(response.statusCode, 403);
    assert.equal(h.calls.length, 0);
  } finally { await app.close(); }
});

test('partner approval issuance is forbidden without withdrawals:approve scope', async () => {
  const h = harness(['withdrawals:submit']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/tenant/withdrawal-approvals',
      headers: {
        'x-api-key': h.apiKey,
        'idempotency-key': 'partner-approval-key-001'
      },
      payload: {
        fromPublicKey: sender,
        toPublicKey: recipient,
        amountSol: '0.25',
        approvalReference: 'partner-approval-001'
      }
    });
    assert.equal(response.statusCode, 403);
    assert.equal(h.calls.length, 0);
  } finally { await app.close(); }
});

test('tenant withdrawal estimate uses authenticated tenant identity', async () => {
  const h = harness();
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tenant/withdrawals/estimate',
      headers: { 'x-api-key': h.apiKey },
      payload: { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.25' }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(h.calls[0], ['estimate', {
      tenantId: '42', fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.25'
    }]);
  } finally { await app.close(); }
});

test('tenant withdrawal submit requires idempotency key and a partner approval reference', async () => {
  const h = harness();
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tenant/withdrawals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'tenant-withdrawal-key-001' },
      payload: { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.25', approvalReference: 'partner-approval-001' }
    });
    assert.equal(response.statusCode, 201);
    assert.equal(h.calls[0][0], 'submit');
    assert.equal(h.calls[0][1].tenantId, '42');
    assert.equal(h.calls[0][1].idempotencyKey, 'tenant-withdrawal-key-001');
    assert.equal(h.calls[0][1].approvalReference, 'partner-approval-001');
    assert.equal(h.calls[0][1].credentialId, '1');
  } finally { await app.close(); }
});

test('tenant withdrawal history is scoped to the authenticated tenant', async () => {
  const h = harness(['withdrawals:read']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'GET', url: '/api/v1/tenant/withdrawals?limit=10&offset=5',
      headers: { 'x-api-key': h.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(h.calls[0], ['list', { tenantId: '42', limit: 10, offset: 5 }]);
  } finally { await app.close(); }
});

test('tenant withdrawal detail lookup receives authenticated tenant and idempotency key', async () => {
  const h = harness(['withdrawals:read']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'GET', url: '/api/v1/tenant/withdrawals/tenant-withdrawal-key-001',
      headers: { 'x-api-key': h.apiKey }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(h.calls[0], ['get', { tenantId: '42', idempotencyKey: 'tenant-withdrawal-key-001' }]);
  } finally { await app.close(); }
});
test('tenant withdrawal submit accepts the supported withdrawals:submit scope', async () => {
  const h = harness(['withdrawals:submit']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tenant/withdrawals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'tenant-withdrawal-key-001' },
      payload: { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.25', approvalReference: 'partner-approval-001' }
    });
    assert.equal(response.statusCode, 201);
    assert.equal(h.calls[0][0], 'submit');
  } finally { await app.close(); }
});

test('tenant withdrawal routes enforce operation scopes', async () => {
  const h = harness(['withdrawals:estimate']);
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tenant/withdrawals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'tenant-withdrawal-key-001' },
      payload: { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.25', approvalReference: 'partner-approval-001' }
    });
    assert.equal(response.statusCode, 403);
    assert.equal(h.calls.length, 0);
  } finally { await app.close(); }
});

test('server-owned ambiguous withdrawal returns 202 and a status link without submitting twice', async () => {
  const h = harness(); h.services.deps.serverManagedWithdrawals = true;
  let submits = 0;
  h.services.tenantWithdrawals.submit = async () => {
    submits++; throw Object.assign(new Error('Uncertain network result'), { code: 'WITHDRAWAL_RECONCILIATION_REQUIRED', statusCode: 503 });
  };
  h.services.tenantWithdrawals.get = async () => ({ status: 'processing', workflowStage: 'reconciliation_required', signature: 'saved-signature' });
  const app = buildTenantTestServer(h);
  try {
    const response = await app.inject({ method: 'POST', url: '/api/v1/tenant/withdrawals',
      headers: { 'x-api-key': h.apiKey, 'idempotency-key': 'tenant-withdrawal-key-001' },
      payload: { fromPublicKey: sender, toPublicKey: recipient, amountSol: '0.001', approvalReference: 'partner-approval-001' } });
    assert.equal(response.statusCode, 202); assert.equal(submits, 1);
    const result = response.json();
    assert.equal(result.terminal, false); assert.equal(result.reservationReleased, false);
    assert.equal(result.serverManaged, true); assert.equal(result.requiresReconciliation, true);
    assert.equal(result.statusUrl, '/api/v1/tenant/withdrawals/tenant-withdrawal-key-001');
  } finally { await app.close(); }
});
