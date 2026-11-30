import test from 'node:test';
import assert from 'node:assert/strict';
import { createSweeperService } from '../src/core/sweeper/sweeper.service.js';

const SOURCE = '11111111111111111111111111111111';
const DESTINATION = 'Stake11111111111111111111111111111111111111';
const SIGNATURE = '5'.repeat(88);

function harness({ balance = '100000', executionEnabled = true, failLedger = false, tenantId = null, remoteWalletSigner = null, activeWithdrawal = false } = {}) {
  const policy = {
    id: '3', tenant_id: tenantId, network: 'devnet',
    destination_public_key: DESTINATION, enabled: true,
    execution_enabled: executionEnabled, funding_enabled: false,
    min_sol_sweep_lamports: '1000', retain_lamports: '10000',
    max_fee_lamports: '100000', max_sweeps_per_wallet_day: 20,
    policy_version: '1'
  };
  const source = {
    id: '9', tenant_id: tenantId, hd_wallet_id: '2', account_index: 0,
    public_key: SOURCE, network: 'devnet',
    account_status: 'active', parent_status: 'active'
  };
  const jobs = new Map();
  const events = [];
  const ledger = [];
  const calls = [];
  const logs = [];

  async function query(sql, params = []) {
    const text = String(sql);
    calls.push({ sql: text, params });
    if (text.includes('FROM api_idempotency_keys')) return activeWithdrawal ? { rows: [{ id: '901' }], rowCount: 1 } : { rows: [], rowCount: 0 };
    if (text.includes('FROM sweep_jobs') && text.includes('source_public_key')) return { rows: [], rowCount: 0 };
    if (text.includes('FROM sweep_policies')) return { rows: [policy], rowCount: 1 };
    if (text.includes('FROM wallet_accounts a')) return { rows: [source], rowCount: 1 };
    if (text.includes('INSERT INTO sweep_jobs')) {
      const row = {
        id: '41', tenant_id: params[0], policy_id: params[1],
        policy_version: params[2], network: params[3],
        source_public_key: params[4], hd_wallet_id: params[5],
        destination_public_key: params[6], asset_type: 'sol',
        source_balance_raw: params[7], amount_raw: params[8],
        estimated_fee_lamports: params[9], rent_exempt_lamports: params[10],
        observed_slot: params[11], idempotency_key: params[12],
        status: params[13], transaction_signature: null,
        error_code: null, error_message: null, created_at: new Date(), updated_at: new Date()
      };
      if (jobs.has(row.id)) return { rows: [], rowCount: 0 };
      jobs.set(row.id, row);
      return { rows: [row], rowCount: 1 };
    }
    if (text.includes("WHERE network = $1 AND status = 'submitted'")) {
      return { rows: [...jobs.values()].filter((row) => row.status === 'submitted'), rowCount: [...jobs.values()].filter((row) => row.status === 'submitted').length };
    }
    if (text.includes('SELECT * FROM sweep_jobs WHERE idempotency_key')) {
      return { rows: [], rowCount: 0 };
    }
    if (/COUNT\(\*\)::text AS total[\s\S]*FROM sweep_jobs/.test(text)) {
      return { rows: [{ total: '0' }], rowCount: 1 };
    }
    if (text.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }], rowCount: 1 };
    if (text.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 1 };
    if (text.includes('SELECT * FROM sweep_jobs')) {
      const row = jobs.get(String(params[0]));
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (text.includes('UPDATE sweep_jobs') && text.includes("SET status = 'submitted'")) {
      const row = jobs.get(String(params[0]));
      if (!row || row.status !== 'planned' || row.transaction_signature !== null) return { rows: [], rowCount: 0 };
      row.status = 'submitted';
      row.transaction_signature = params[1];
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('UPDATE sweep_jobs') && text.includes("status = 'under_review'")) {
      const row = jobs.get(String(params[0]));
      if (row) row.status = 'under_review';
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (text.includes('UPDATE sweep_jobs') && text.includes("status = 'failed'")) {
      const row = jobs.get(String(params[0]));
      if (row) row.status = 'failed';
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (text.includes('UPDATE sweep_jobs') && text.includes("status = 'completed'")) {
      const row = jobs.get(String(params[0]));
      if (!row || row.status !== 'submitted' || row.transaction_signature !== params[1]) return { rows: [], rowCount: 0 };
      row.status = 'completed';
      return { rows: [row], rowCount: 1 };
    }
    if (text.includes('INSERT INTO sweep_events')) {
      events.push({ params });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('FROM blockchain_transactions')) return { rows: [], rowCount: 0 };
    if (text.includes('INSERT INTO blockchain_transactions')) {
      if (failLedger) throw new Error('simulated ledger insert failure');
      const row = {
        id: '88', tenant_id: params[14], signature: params[0],
        direction: params[1], wallet_public_key: params[2],
        hd_wallet_id: params[3], counterparty: params[4],
        amount_lamports: params[5], fee_lamports: params[6],
        network: params[7], commitment: params[8], status: params[9],
        slot: params[10], idempotency_key: params[12], metadata: JSON.parse(params[13])
      };
      ledger.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
    throw new Error(`Unhandled SQL in sweeper test: ${text}`);
  }

  const db = {
    query,
    async connect() {
      return { query, release() {} };
    }
  };
  const rpc = {
    async estimateSolSweep() {
      return { availableLamports: balance, estimatedFeeLamports: '5000' };
    },
    async getSlot() { return 123; },
    async getSignatureStatuses() {
      return { value: [{ confirmationStatus: 'finalized', err: null, slot: 123 }] };
    },
    async getParsedTransaction() {
      return {
        slot: 123,
        transaction: {
          signatures: [SIGNATURE],
          message: {
            instructions: [{
              program: 'system',
              parsed: {
                type: 'transfer',
                info: { source: SOURCE, destination: DESTINATION, lamports: 85000 }
              }
            }]
          }
        },
        meta: { err: null, fee: 5000, innerInstructions: [] }
      };
    },
    formatLamports(value) {
      const n = BigInt(value);
      return `${n / 1_000_000_000n}.${(n % 1_000_000_000n).toString().padStart(9, '0')}`;
    },
    async sendSolWithSigner(input) {
      calls.push({ action: 'broadcast-start' });
      await input.onSigned({ signature: SIGNATURE });
      calls.push({ action: 'broadcast' });
      return {
        sent: true, signature: SIGNATURE, network: 'devnet',
        amountLamports: '85000', feeLamports: '5000',
        confirmationStatus: 'confirmed', slot: 123
      };
    }
  };
  const signer = async (_db, _publicKey, callback) => callback({ keypair: { publicKey: SOURCE } });
  const service = createSweeperService({
    db, rpc, network: 'devnet', commitment: 'confirmed',
    signer, remoteWalletSigner, cipher: {}, executionEnabled: true, log(event, meta) { logs.push({ event, meta }); }
  });
  return { service, rpc, policy, jobs, events, ledger, calls, logs };
}

test('plans a native SOL sweep after exact fee and retained-balance deductions', async () => {
  const h = harness();
  const result = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });

  assert.equal(result.created, true);
  assert.equal(result.job.status, 'planned');
  assert.equal(result.job.sourceBalanceRaw, '100000');
  assert.equal(result.job.estimatedFeeLamports, '5000');
  assert.equal(result.job.retainedLamports, '10000');
  assert.equal(result.job.amountRaw, '85000');
  assert.equal(h.events.length, 1);
});

test('refuses to plan a sweep while the source wallet has a withdrawal in progress', async () => {
  const h = harness({ activeWithdrawal: true });
  await assert.rejects(() => h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE }),
    (error) => error.code === 'WALLET_OPERATION_IN_PROGRESS' && error.statusCode === 409);
  assert.equal(h.calls.some(({ sql }) => sql.includes('INSERT INTO sweep_jobs')), false);
});

test('marks balances below the configured sweep threshold as dust', async () => {
  const h = harness({ balance: '12000' });
  const result = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });

  assert.equal(result.job.status, 'skipped_dust');
  assert.equal(result.job.amountRaw, '0');
  assert.equal(h.calls.some((call) => call.action === 'broadcast'), false);
});

test('does not plan when estimated network fee exceeds the policy ceiling', async () => {
  const h = harness();
  h.rpc.estimateSolSweep = async () => ({ availableLamports: '100000', estimatedFeeLamports: '100001' });

  await assert.rejects(
    () => h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE }),
    (error) => error.code === 'SWEEP_FEE_LIMIT_EXCEEDED'
  );
  assert.equal(h.jobs.size, 0);
});

test('persists the signed signature before broadcast and atomically records the sweep ledger', async () => {
  const h = harness();
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });
  const result = await h.service.executeSolSweep({ jobId: plan.job.id, tenantId: null });

  const signatureWrite = h.calls.findIndex((call) =>
    call.sql?.includes("status = 'submitted'") && call.sql.includes('transaction_signature = $2')
  );
  const broadcast = h.calls.findIndex((call) => call.action === 'broadcast');
  assert.ok(signatureWrite >= 0);
  assert.ok(broadcast > signatureWrite);
  assert.equal(result.job.status, 'submitted');
  assert.equal(result.job.signature, SIGNATURE);
  assert.equal(h.ledger.length, 1);
  assert.equal(h.ledger[0].direction, 'sweep');
  assert.equal(h.ledger[0].amount_lamports, '85000');
  assert.equal(h.events.at(-1).params[3], 'confirmed_waiting_finality');
});

test('refuses execution when the policy execution switch is off', async () => {
  const h = harness({ executionEnabled: false });
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });

  await assert.rejects(
    () => h.service.executeSolSweep({ jobId: plan.job.id, tenantId: null }),
    (error) => error.code === 'SWEEP_EXECUTION_DISABLED'
  );
  assert.equal(h.calls.some((call) => call.action === 'broadcast'), false);
});

test('does not mark a sweep completed if immutable ledger persistence fails after broadcast', async () => {
  const h = harness({ failLedger: true });
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });

  await assert.rejects(
    () => h.service.executeSolSweep({ jobId: plan.job.id, tenantId: null }),
    (error) => error.code === 'SWEEP_RECONCILIATION_REQUIRED' && error.signature === SIGNATURE
  );
  assert.equal(h.jobs.get('41').status, 'submitted');
  assert.equal(h.jobs.get('41').transaction_signature, SIGNATURE);
});


test('reconciles a submitted sweep only after finalized sender, destination and amount evidence', async () => {
  const h = harness();
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });
  const job = h.jobs.get(plan.job.id);
  job.status = 'submitted';
  job.transaction_signature = SIGNATURE;

  const result = await h.service.reconcileSubmittedSweeps();

  assert.equal(result.checked, 1);
  assert.equal(result.completed, 1, JSON.stringify(h.logs));
  assert.equal(h.jobs.get(plan.job.id).status, 'completed');
  assert.equal(h.ledger.length, 1);
  assert.equal(h.ledger[0].signature, SIGNATURE);
  assert.equal(h.ledger[0].direction, 'sweep');
  assert.equal(h.events.at(-1).params[3], 'reconciled_finalized');
});

test('moves a submitted sweep to under_review when finalized transfer details do not match', async () => {
  const h = harness();
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });
  const job = h.jobs.get(plan.job.id);
  job.status = 'submitted';
  job.transaction_signature = SIGNATURE;
  h.rpc.getParsedTransaction = async () => ({
    slot: 123,
    transaction: {
      signatures: [SIGNATURE],
      message: {
        instructions: [{
          program: 'system',
          parsed: {
            type: 'transfer',
            info: { source: SOURCE, destination: DESTINATION, lamports: 123 }
          }
        }]
      }
    },
    meta: { err: null, fee: 5000, innerInstructions: [] }
  });

  const result = await h.service.reconcileSubmittedSweeps();

  assert.equal(result.underReview, 1, JSON.stringify(h.logs));
  assert.equal(h.jobs.get(plan.job.id).status, 'under_review');
  assert.equal(h.ledger.length, 0);
});


test('rechecks the live balance and preserves the configured SOL reserve before signing', async () => {
  const h = harness();
  const plan = await h.service.planSolSweep({ tenantId: null, sourcePublicKey: SOURCE });
  h.rpc.estimateSolSweep = async () => ({
    availableLamports: '95000',
    estimatedFeeLamports: '5000'
  });

  await assert.rejects(
    () => h.service.executeSolSweep({ jobId: plan.job.id, tenantId: null }),
    (error) => error.code === 'SWEEP_BALANCE_CHANGED'
  );
  assert.equal(h.calls.some((call) => call.action === 'broadcast'), false);
  assert.equal(h.jobs.get(plan.job.id).status, 'planned');
});

test('rejects automatic funding requests because child-wallet top-ups are disabled in Phase 6A', async () => {
  const h = harness();
  await assert.rejects(
    () => h.service.configurePolicy({
      tenantId: null,
      destinationPublicKey: DESTINATION,
      enabled: true,
      executionEnabled: false,
      fundingEnabled: true
    }),
    (error) => error.code === 'SWEEP_FUNDING_UNAVAILABLE'
  );
});

test('remote sweep binds its approval and intent and propagates authority failure without local signing', async () => {
  const failure = new Error('authority unavailable');
  const h = harness({ tenantId: '42', remoteWalletSigner: {
    forWallet(context) {
      assert.equal(context.tenantId, '42');
      assert.equal(context.hdWalletId, '2');
      assert.equal(context.accountIndex, 0);
      assert.equal(context.intentId, 'sweep-job-intent:41');
      assert.equal(context.approvalReference, 'sweep-approval-job:41');
      return async () => { throw failure; };
    }
  } });
  await h.service.planSolSweep({ tenantId: '42', sourcePublicKey: SOURCE });
  h.rpc.sendSolWithSigner = async (options) => {
    assert.equal(options.getKeypair, undefined);
    return options.signMessage(Buffer.from('public message'));
  };
  await assert.rejects(() => h.service.executeSolSweep({ tenantId: '42', jobId: '41' }), (error) => error === failure);
  assert.equal(h.calls.some((call) => call.action === 'broadcast'), false);
});
