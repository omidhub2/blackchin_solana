import test from 'node:test';
import assert from 'node:assert/strict';
import { assertRecipientFunding } from '../src/core/withdrawals/recipient-funding.js';
import { createTenantWithdrawalService } from '../src/core/withdrawals/tenant-withdrawal.service.js';
import { createTenantWithdrawalPolicyService } from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

const FROM = '11111111111111111111111111111111';
const TO = 'Stake11111111111111111111111111111111111111';
const input = { tenantId: '42', credentialId: '7', fromPublicKey: FROM, toPublicKey: TO,
  amountSol: '0.0001', approvalReference: 'funding-approval-001', idempotencyKey: 'funding-withdrawal-001' };

test('empty recipient requires exactly 0.001 SOL; partial funding reports only the shortfall', async () => {
  for (const [balance, amount, required] of [['0', '100000', '0.001'], ['900000', '99999', '0.0001']]) {
    await assert.rejects(assertRecipientFunding({ rpc: { getBalance: async () => ({ lamports: balance, network: 'devnet' }) },
      network: 'devnet', toPublicKey: TO, amountLamports: amount }), e => {
      assert.equal(e.code, 'RECIPIENT_INITIAL_FUNDING_REQUIRED');
      assert.equal(e.statusCode, 400);
      assert.equal(e.details.minimumTransferSol, required);
      assert.equal(e.details.minimumRecipientBalanceSol, '0.001');
      assert.equal(e.details.recipientBalanceLamports, balance);
      return true;
    });
  }
});

test('exact initial funding and tiny subsequent deposits into funded accounts are accepted', async () => {
  for (const [balance, amount] of [['0', '1000000'], ['900000', '100000'], ['1000000', '1'], ['2000000', '100000']]) {
    const result = await assertRecipientFunding({ rpc: { getBalance: async () => ({ lamports: balance, network: 'devnet' }) },
      network: 'devnet', toPublicKey: TO, amountLamports: amount });
    assert.equal(result.recipientBalanceLamports, balance);
  }
});

test('unavailable, malformed or wrong-network balance never bypasses initial-funding checks', async () => {
  for (const value of [undefined, { lamports: '-1' }, { lamports: '0.5' }, { lamports: 'garbage' },
    { lamports: '1000000', network: 'mainnet-beta' }, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(assertRecipientFunding({ rpc: { getBalance: async () => value }, network: 'devnet',
      toPublicKey: TO, amountLamports: '1000000' }), { code: 'RECIPIENT_BALANCE_UNAVAILABLE' });
  }
  await assert.rejects(assertRecipientFunding({ rpc: { getBalance: async () => { throw new Error('private RPC detail'); } },
    network: 'devnet', toPublicKey: TO, amountLamports: '1000000' }), e => {
    assert.equal(e.code, 'RECIPIENT_BALANCE_UNAVAILABLE');
    assert.doesNotMatch(e.message, /private/); return true;
  });
});

function service(balance = '0', prior = null) {
  const queries = []; let authorized = 0, balances = 0;
  const db = {
    async connect() { return { query: (...args) => db.query(...args), release() {} }; },
    async query(sql, params) {
      const q = String(sql); queries.push(q);
      if (q.includes('FROM wallet_accounts')) return { rows: [{ id: '1', hd_wallet_id: '7', public_key: FROM,
        account_index: 0, wallet_type: 'hd_child', network: 'devnet', status: 'active' }], rowCount: 1 };
      if (q.includes('FROM hd_wallets')) return { rows: [{ id: '7', network: 'devnet', status: 'active' }], rowCount: 1 };
      if (q.includes('SELECT status, workflow_stage')) return { rows: prior ? [prior] : [], rowCount: prior ? 1 : 0 };
      if (q.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }], rowCount: 1 };
      if (q.includes('FROM sweep_jobs')) return { rows: [], rowCount: 0 };
      if (q.includes('INSERT INTO api_idempotency_keys')) return { rows: [{ id: '1' }], rowCount: prior ? 0 : 1 };
      if (q.includes('SELECT id, request_hash')) return { rows: [prior], rowCount: 1 };
      if (q.includes('UPDATE api_idempotency_keys')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }
  };
  const rpc = { getBalance: async () => { balances++; return { lamports: balance, network: 'devnet' }; },
    estimateTransfer: async () => { assert.fail('Invalid funding must not reach transfer estimation'); },
    sendSolWithSigner: async () => { assert.fail('Invalid funding must not reach signing or Authority'); } };
  const withdrawals = createTenantWithdrawalService({ db, rpc, network: 'devnet',
    tenantWithdrawalPolicy: { async authorize() { authorized++; return false; } } });
  return { withdrawals, db, rpc, queries, counts: () => ({ authorized, balances }) };
}

test('estimate and direct submit reject before reserving a key, consuming an approval or contacting Authority', async () => {
  for (const operation of ['estimate', 'submit']) {
    const f = service();
    await assert.rejects(f.withdrawals[operation](input), { code: 'RECIPIENT_INITIAL_FUNDING_REQUIRED' });
    assert.equal(f.counts().authorized, 0);
    assert.equal(f.queries.some(q => /INSERT|UPDATE/.test(q)), false);
  }
});

test('initial-funding threshold is rechecked when the server resumes after administrator approval', async () => {
  const f = service('0', { status: 'processing', workflow_stage: 'awaiting_authority', transaction_signature: null });
  await assert.rejects(f.withdrawals.submit(input, { resumeOnly: true }), { code: 'RECIPIENT_INITIAL_FUNDING_REQUIRED' });
  assert.equal(f.counts().authorized, 0);
  assert.equal(f.queries.some(q => /INSERT|UPDATE/.test(q)), false);
});

test('new partner and dashboard approvals fail before any database mutation', async () => {
  for (const requireApprovalScope of [false, true]) {
    const f = service();
    const policy = createTenantWithdrawalPolicyService({ db: f.db, rpc: f.rpc });
    const { hashTenantWithdrawalRequest } = await import('../src/core/withdrawals/tenant-withdrawal-policy.service.js');
    const binding = { ...input, amountLamports: '100000', network: 'devnet' };
    await assert.rejects(policy.issueApproval({ tenantId: '42', credentialId: '7',
      walletPublicKey: FROM, destinationPublicKey: TO, amountLamports: '100000', network: 'devnet',
      approvalReference: input.approvalReference, requestHash: hashTenantWithdrawalRequest(binding),
      issuer: 'fixture-partner', issuerEventId: 'fixture-funding-event-001', requireApprovalScope,
      expiresAt: new Date(Date.now() + 600000) }), { code: 'RECIPIENT_INITIAL_FUNDING_REQUIRED' });
    assert.equal(f.queries.some(q => /INSERT|UPDATE/.test(q)), false);
  }
});

test('completed idempotency replay remains unchanged even when recipient is now empty or RPC is unavailable', async () => {
  const { hashTenantWithdrawalRequest } = await import('../src/core/withdrawals/tenant-withdrawal-policy.service.js');
  const response = { sent: true, signature: 'fixture-original-signature' };
  const prior = { status: 'completed', workflow_stage: 'completed', transaction_signature: response.signature,
    request_hash: hashTenantWithdrawalRequest({ ...input, amountLamports: '100000', network: 'devnet' }),
    wallet_public_key: FROM, to_public_key: TO, amount_lamports: '100000', network: 'devnet',
    approval_reference: input.approvalReference, operation: 'withdrawal', response_json: response };
  const f = service('0', prior);
  assert.deepEqual(await f.withdrawals.submit(input), { ...response, replayed: true });
  assert.equal(f.counts().balances, 0); assert.equal(f.counts().authorized, 0);
});
