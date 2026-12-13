import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTenantWithdrawalPolicyService,
  hashTenantWithdrawalRequest
} from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

const SENDER = '11111111111111111111111111111111';
const RECIPIENT = 'Stake11111111111111111111111111111111111111';
const REQUEST = {
  fromPublicKey: SENDER,
  toPublicKey: RECIPIENT,
  amountLamports: '100000000',
  network: 'devnet',
  approvalReference: 'approval-tenant-0001'
};

function makeHarness({
  policy = {
    enabled: true, emergency_frozen: false,
    max_single_lamports: '200000000',
    max_daily_lamports: '500000000',
    max_weekly_lamports: '1000000000',
    max_daily_count: 5, max_weekly_count: 10, policy_version: '3'
  },
  destination = true,
  approval = true,
  usage = {
    daily_lamports: '100000000', daily_count: '1',
    weekly_lamports: '200000000', weekly_count: '2'
  }
} = {}) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      const query = String(sql);
      calls.push({ query, params });
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(query.trim())) {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes('FROM tenant_withdrawal_policies')) {
        return { rows: policy ? [policy] : [], rowCount: policy ? 1 : 0 };
      }
      if (query.includes('FROM tenant_withdrawal_destinations')) {
        return { rows: destination ? [{ id: '5' }] : [], rowCount: destination ? 1 : 0 };
      }
      if (query.includes('FROM tenant_withdrawal_approvals')) {
        return { rows: approval ? [{
          tenant_id: '42', credential_id: '7',
          approval_reference: REQUEST.approvalReference,
          request_hash: hashTenantWithdrawalRequest(REQUEST),
          wallet_public_key: SENDER, destination_public_key: RECIPIENT,
          network: 'devnet', asset: 'SOL', amount_lamports: '100000000',
          status: 'approved', expires_at: new Date(Date.now() + 60_000)
        }] : [], rowCount: approval ? 1 : 0 };
      }
      if (query.includes('FROM tenant_withdrawal_policy_events')) {
        return { rows: [usage], rowCount: 1 };
      }
      if (query.includes('UPDATE tenant_withdrawal_approvals')) {
        return { rows: [], rowCount: 1 };
      }
      if (query.includes('INSERT INTO tenant_withdrawal_policy_events')) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error('Unexpected SQL: ' + query);
    },
    release() { calls.push({ query: 'RELEASE', params: [] }); }
  };
  return {
    calls,
    db: { async connect() { return client; } }
  };
}

function input() {
  return {
    tenantId: '42',
    credentialId: '7',
    approvalReference: REQUEST.approvalReference,
    idempotencyKey: 'tenant-withdrawal-key-001',
    requestHash: hashTenantWithdrawalRequest(REQUEST),
    fromPublicKey: SENDER,
    toPublicKey: RECIPIENT,
    amountLamports: '100000000',
    network: 'devnet'
  };
}

test('tenant withdrawal policy atomically authorizes and consumes a bound approval', async () => {
  const h = makeHarness();
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: h.db });
  const result = await policy.authorize(input());

  assert.equal(result.allowed, true);
  assert.equal(result.decision, 'allowed');
  assert.equal(result.policyVersion, '3');
  assert.ok(h.calls.some((call) => /FROM tenant_withdrawal_policies[\s\S]*FOR UPDATE/i.test(call.query)));
  assert.ok(h.calls.some((call) => call.query.includes("SET status = 'consumed'")));
  assert.ok(h.calls.some((call) => call.query.includes('INSERT INTO tenant_withdrawal_policy_events') &&
    call.params[4] === 'allowed'));
  assert.ok(h.calls.some((call) => call.query.trim() === 'COMMIT'));
  assert.ok(h.calls.some((call) => call.query === 'RELEASE'));
});

test('tenant withdrawal policy fails closed when a tenant has no policy row', async () => {
  const h = makeHarness({ policy: null });
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: h.db });
  const result = await policy.authorize(input());

  assert.equal(result.allowed, false);
  assert.equal(result.reasonCode, 'POLICY_NOT_CONFIGURED');
  assert.equal(h.calls.some((call) => call.query.includes('FROM tenant_withdrawal_destinations')), false);
  assert.ok(h.calls.some((call) => call.query.includes('INSERT INTO tenant_withdrawal_policy_events') &&
    call.params[4] === 'denied'));
});

test('emergency freeze prevents destination, approval and signing authorization', async () => {
  const h = makeHarness({ policy: {
    enabled: true, emergency_frozen: true,
    max_single_lamports: '200000000',
    max_daily_lamports: '500000000',
    max_weekly_lamports: '1000000000',
    max_daily_count: 5, max_weekly_count: 10, policy_version: '4'
  } });
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: h.db });
  const result = await policy.authorize(input());

  assert.equal(result.allowed, false);
  assert.equal(result.decision, 'frozen');
  assert.equal(result.reasonCode, 'EMERGENCY_FREEZE_ACTIVE');
  assert.equal(h.calls.some((call) => call.query.includes('FROM tenant_withdrawal_approvals')), false);
});

test('zero withdrawal limits fail closed instead of meaning unlimited spending', async () => {
  const h = makeHarness({ policy: {
    enabled: true, emergency_frozen: false,
    max_single_lamports: '0',
    max_daily_lamports: '500000000',
    max_weekly_lamports: '1000000000',
    max_daily_count: 5, max_weekly_count: 10, policy_version: '5'
  } });
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: h.db });
  const result = await policy.authorize(input());

  assert.equal(result.allowed, false);
  assert.equal(result.reasonCode, 'POLICY_LIMITS_NOT_CONFIGURED');
  assert.equal(h.calls.some((call) => call.query.includes('FROM tenant_withdrawal_approvals')), false);
});

test('tenant withdrawal policy enforces the daily amount limit under the tenant row lock', async () => {
  const h = makeHarness({ usage: {
    daily_lamports: '450000000', daily_count: '1',
    weekly_lamports: '450000000', weekly_count: '1'
  } });
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: h.db });
  const result = await policy.authorize(input());

  assert.equal(result.allowed, false);
  assert.equal(result.decision, 'limited');
  assert.equal(result.reasonCode, 'DAILY_WITHDRAWAL_AMOUNT_LIMIT_EXCEEDED');
  assert.equal(h.calls.some((call) => call.query.includes("SET status = 'consumed'")), false);
});


test('policy configuration always leaves withdrawals frozen until explicit unfreeze', async () => {
  const calls = [];
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query(sql, params) {
      calls.push({ query: String(sql), params });
      return {
        rowCount: 1,
        rows: [{
          tenant_id: '42', enabled: true, emergency_frozen: true,
          freeze_reason: 'Policy changed; explicit unfreeze required',
          max_single_lamports: params[2], max_daily_lamports: params[3],
          max_weekly_lamports: params[4], max_daily_count: params[5],
          max_weekly_count: params[6], policy_version: '1',
          updated_by: params[7], created_at: new Date(), updated_at: new Date()
        }]
      };
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const result = await policy.configurePolicy({
    tenantId: '42', enabled: true,
    maxSingleLamports: '100000000',
    maxDailyLamports: '500000000',
    maxWeeklyLamports: '2000000000',
    maxDailyCount: 5, maxWeeklyCount: 20,
    updatedBy: 'admin@example.com'
  });

  assert.equal(result.enabled, true);
  assert.equal(result.emergencyFrozen, true);
  assert.match(calls[0].query, /INSERT INTO tenant_withdrawal_policies/);
  assert.doesNotMatch(calls[0].query, /ON CONFLICT \(tenant_id\) DO UPDATE/);
});

test('destination activation requires a different second approver', async () => {
  let paramsSeen;
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query(sql, params) {
      paramsSeen = params;
      assert.match(String(sql), /created_by IS DISTINCT FROM \$3/);
      return {
        rowCount: 1,
        rows: [{
          id: '9', tenant_id: '42', network: 'devnet', asset: 'SOL',
          destination_public_key: RECIPIENT, status: 'active',
          label: 'treasury', created_by: 'maker@example.com',
          approved_by: 'checker@example.com', approved_at: new Date(),
          revoked_at: null, created_at: new Date()
        }]
      };
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const result = await policy.activateDestination({
    tenantId: '42', destinationId: '9', approvedBy: 'checker@example.com'
  });

  assert.equal(result.status, 'active');
  assert.deepEqual(paramsSeen, ['42', '9', 'checker@example.com']);
});

for (const partner of [false, true]) {
test(`approval issuance uses the correct credential boundary: partner=${partner}`, async () => {
  const calls = [];
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query(sql, params) {
      const query = String(sql);
      calls.push({ query, params });
      if (query.includes('FROM tenant_withdrawal_approvals')) {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes('FROM tenant_withdrawal_policies')) {
        return { rows: [{ enabled: true, emergency_frozen: false }], rowCount: 1 };
      }
      if (query.includes('FROM tenant_withdrawal_destinations')) {
        return { rows: [{ id: '9' }], rowCount: 1 };
      }
      if (query.includes('FROM wallet_accounts')) {
        return { rows: [{ id: '10' }], rowCount: 1 };
      }
      if (query.includes('INSERT INTO tenant_withdrawal_approvals')) {
        return {
          rowCount: 1,
          rows: [{
            tenant_id: '42', credential_id: '7',
            approval_reference: REQUEST.approvalReference,
            request_hash: hashTenantWithdrawalRequest(REQUEST),
            wallet_public_key: SENDER, destination_public_key: RECIPIENT,
            network: 'devnet', asset: 'SOL', amount_lamports: '100000000',
            status: 'approved', issuer: 'dashboard:admin@example.com',
            issuer_event_id: 'e2e4aef8-67f7-43f2-a6f0-85bb03fbb4a1',
            expires_at: new Date(Date.now() + 60_000), approved_at: new Date()
          }]
        };
      }
      throw new Error('Unexpected SQL: ' + query);
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const approval = await policy.issueApproval({
    tenantId: '42', credentialId: '7',
    approvalReference: REQUEST.approvalReference,
    requestHash: hashTenantWithdrawalRequest(REQUEST),
    walletPublicKey: SENDER, destinationPublicKey: RECIPIENT,
    amountLamports: '100000000', network: 'devnet',
    expiresAt: new Date(Date.now() + 60_000),
    issuer: partner ? 'tenant_credential:7' : 'dashboard:admin@example.com',
    requireApprovalScope: partner
  });

  assert.equal(approval.tenantId, '42');
  assert.equal(approval.status, 'approved');
  assert.equal(calls.length, 5);
  if (partner) {
    assert.match(calls[4].query, /private.can_issue_tenant_withdrawal_approval/);
    assert.doesNotMatch(calls[4].query, /FROM tenant_api_credentials/);
  } else {
    assert.match(calls[4].query, /FROM tenant_api_credentials/);
    assert.match(calls[4].query, /c.revoked_at IS NULL/);
    assert.match(calls[4].query, /c.expires_at > statement_timestamp\(\)/);
  }
  assert.equal(calls[4].params[11], partner);
});
}


test('partner approval issuance replays the same approval for the same issuer idempotency key', async () => {
  const prior = {
    tenant_id: '42', credential_id: '7',
    approval_reference: REQUEST.approvalReference,
    request_hash: hashTenantWithdrawalRequest(REQUEST),
    wallet_public_key: SENDER, destination_public_key: RECIPIENT,
    network: 'devnet', asset: 'SOL', amount_lamports: '100000000',
    status: 'approved', issuer: 'tenant_credential:7',
    issuer_event_id: 'partner-approval-key-001',
    expires_at: new Date(Date.now() + 60_000), approved_at: new Date()
  };
  const calls = [];
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query(sql, params) {
      calls.push({ query: String(sql), params });
      return { rows: [prior], rowCount: 1 };
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const result = await policy.issueApproval({
    tenantId: '42', credentialId: '7',
    approvalReference: REQUEST.approvalReference,
    requestHash: hashTenantWithdrawalRequest(REQUEST),
    walletPublicKey: SENDER, destinationPublicKey: RECIPIENT,
    amountLamports: '100000000', network: 'devnet',
    expiresAt: new Date(Date.now() + 120_000),
    issuer: 'tenant_credential:7',
    issuerEventId: 'partner-approval-key-001',
    requireApprovalScope: true
  });

  assert.equal(result.replayed, true);
  assert.equal(result.issuerEventId, 'partner-approval-key-001');
  assert.equal(calls.length, 1);
});

test('partner approval idempotency key cannot be reused for a different binding', async () => {
  const prior = {
    tenant_id: '42', credential_id: '7',
    approval_reference: REQUEST.approvalReference,
    request_hash: hashTenantWithdrawalRequest(REQUEST),
    wallet_public_key: SENDER, destination_public_key: RECIPIENT,
    network: 'devnet', asset: 'SOL', amount_lamports: '100000000',
    status: 'approved', issuer: 'tenant_credential:7',
    issuer_event_id: 'partner-approval-key-001',
    expires_at: new Date(Date.now() + 60_000), approved_at: new Date()
  };
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query() { return { rows: [prior], rowCount: 1 }; }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  await assert.rejects(() => policy.issueApproval({
    tenantId: '42', credentialId: '7',
    approvalReference: REQUEST.approvalReference,
    requestHash: hashTenantWithdrawalRequest({ ...REQUEST, amountLamports: '200000000' }),
    walletPublicKey: SENDER, destinationPublicKey: RECIPIENT,
    amountLamports: '200000000', network: 'devnet',
    expiresAt: new Date(Date.now() + 60_000),
    issuer: 'tenant_credential:7',
    issuerEventId: 'partner-approval-key-001',
    requireApprovalScope: true
  }), (error) => error.statusCode === 409 && error.code === 'WITHDRAWAL_APPROVAL_KEY_REUSED');
});

test('policy creation rejects a second policy for the same tenant', async () => {
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query() {
      const error = new Error('duplicate key');
      error.code = '23505';
      throw error;
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  await assert.rejects(() => policy.configurePolicy({
    tenantId: '42', enabled: true,
    maxSingleLamports: '100000000',
    maxDailyLamports: '500000000',
    maxWeeklyLamports: '2000000000',
    maxDailyCount: 5, maxWeeklyCount: 20,
    updatedBy: 'admin@example.com'
  }), (error) => error.statusCode === 409 && error.code === 'WITHDRAWAL_POLICY_EXISTS');
});

test('policy editing updates the existing row, freezes it and revokes outstanding approvals', async () => {
  const calls = [];
  const db = {
    async connect() { throw new Error('transaction not needed in this test'); },
    async query(sql, params) {
      calls.push({ query: String(sql), params });
      if (String(sql).includes('UPDATE tenant_withdrawal_policies')) {
        return { rowCount: 1, rows: [{
          tenant_id: '42', enabled: true, emergency_frozen: true,
          freeze_reason: 'Policy changed; explicit unfreeze required',
          max_single_lamports: params[2], max_daily_lamports: params[3],
          max_weekly_lamports: params[4], max_daily_count: params[5],
          max_weekly_count: params[6], policy_version: '2',
          updated_by: params[7], created_at: new Date(), updated_at: new Date()
        }] };
      }
      return { rowCount: 1, rows: [] };
    }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const result = await policy.updatePolicy({
    tenantId: '42', enabled: true,
    maxSingleLamports: '100000000',
    maxDailyLamports: '500000000',
    maxWeeklyLamports: '2000000000',
    maxDailyCount: 5, maxWeeklyCount: 20,
    updatedBy: 'admin@example.com'
  });
  assert.equal(result.policyVersion, '2');
  assert.match(calls[0].query, /UPDATE tenant_withdrawal_policies/);
  assert.match(calls[0].query, /emergency_frozen = TRUE/);
  assert.match(calls[1].query, /UPDATE tenant_withdrawal_approvals/);
});

test('policy deletion locks the row, revokes approvals and writes an audit event in one transaction', async () => {
  const calls = [];
  const client = {
    async query(sql, params) {
      const query = String(sql);
      calls.push({ query, params });
      if (query.includes('SELECT tenant_id FROM tenant_withdrawal_policies')) {
        return { rowCount: 1, rows: [{ tenant_id: '42' }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() { calls.push({ query: 'RELEASE', params: [] }); }
  };
  const db = {
    async connect() { return client; },
    async query() { throw new Error('pool query should not be used'); }
  };
  const policy = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db });
  const result = await policy.deletePolicy({ tenantId: '42', deletedBy: 'admin@example.com' });
  assert.deepEqual(result, { tenantId: '42', deleted: true });
  assert.equal(calls[0].query, 'BEGIN');
  assert.match(calls[1].query, /FOR UPDATE/);
  assert.match(calls[2].query, /UPDATE tenant_withdrawal_approvals/);
  assert.match(calls[3].query, /DELETE FROM tenant_withdrawal_policies/);
  assert.match(calls[4].query, /INSERT INTO operational_events/);
  assert.equal(calls[5].query, 'COMMIT');
  assert.equal(calls.at(-1).query, 'RELEASE');
});

for (const failure of [null, 'not-revoked', 'approval-update']) {
  test(`destination reactivation is atomic and clears old approvals: ${failure ?? 'success'}`, async () => {
    const calls = [];
    const client = {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes('UPDATE tenant_withdrawal_destinations')) {
          assert.match(sql, /status='revoked'/);
          assert.match(sql, /approved_by=NULL, approved_at=NULL/);
          assert.deepEqual(params, ['42', '9', 'requester@example.com']);
          return { rowCount: failure === 'not-revoked' ? 0 : 1, rows: [{
            id: '9', tenant_id: '42', network: 'mainnet-beta', asset: 'SOL',
            destination_public_key: RECIPIENT, status: 'pending', created_by: params[2],
            approved_by: null, approved_at: null, revoked_at: null
          }] };
        }
        if (sql.includes('UPDATE tenant_withdrawal_approvals')) {
          if (failure === 'approval-update') throw new Error('write failed');
          assert.deepEqual(params, ['42', 'mainnet-beta', RECIPIENT]);
          assert.match(sql, /status='approved'/);
        }
        return { rows: [], rowCount: 0 };
      },
      release() { calls.push({ sql: 'RELEASE' }); }
    };
    const service = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }) }, db: { connect: async () => client } });
    const operation = service.requestDestinationReactivation({ tenantId: '42', destinationId: '9', requestedBy: 'requester@example.com' });
    if (failure) {
      await assert.rejects(operation);
      assert.equal(calls.some(c => c.sql === 'COMMIT'), false);
      assert.equal(calls.at(-2).sql, 'ROLLBACK');
    } else {
      assert.equal((await operation).status, 'pending');
      assert.equal(calls.at(-2).sql, 'COMMIT');
    }
    assert.equal(calls.at(-1).sql, 'RELEASE');
  });
}
