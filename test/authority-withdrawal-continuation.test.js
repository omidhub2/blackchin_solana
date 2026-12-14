import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createAuthorityWithdrawalContinuation } from '../src/core/withdrawals/authority-withdrawal-continuation.service.js';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';
import { hashTenantWithdrawalRequest } from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

const FROM = '11111111111111111111111111111111';
const TO = 'Stake11111111111111111111111111111111111111';
async function fixture(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  const query = async (sql, params) => {
    const r = await pg.query(sql, params);
    return { ...r, rowCount: r.rows.length || r.affectedRows || 0 };
  };
  await pg.exec(`CREATE TABLE tenants(id bigint PRIMARY KEY,status text);
    CREATE TABLE tenant_api_credentials(id bigint PRIMARY KEY,tenant_id bigint,status text,
      revoked_at timestamptz,expires_at timestamptz,scopes text[]);
    CREATE TABLE api_idempotency_keys(id bigint PRIMARY KEY,tenant_id bigint,tenant_credential_id bigint,
      idempotency_key text,approval_reference text,request_hash text,wallet_public_key text,to_public_key text,
      amount_lamports numeric,network text,operation text,status text,workflow_stage text,transaction_signature text);
    CREATE TABLE tenant_withdrawal_approvals(tenant_id bigint,credential_id bigint,
      approval_reference text,status text,expires_at timestamptz);
    INSERT INTO tenants VALUES(42,'active');
    INSERT INTO tenant_api_credentials VALUES(7,42,'active',NULL,NULL,ARRAY['withdrawals:submit']);`);
  const insert = async (id, stage = 'awaiting_authority') => {
    const reference = `fixture-withdrawal-${id}`;
    const hash = hashTenantWithdrawalRequest({ fromPublicKey: FROM, toPublicKey: TO,
      amountLamports: '100001', network: 'devnet', approvalReference: reference });
    await query(`INSERT INTO api_idempotency_keys VALUES($1,42,7,$2,$2,$3,$4,$5,100001,'devnet',
      'withdrawal','processing',$6,NULL)`, [id, reference, hash, FROM, TO, stage]);
    await query(`INSERT INTO tenant_withdrawal_approvals VALUES(42,7,$1,'consumed',now()+interval '15 minutes')`, [reference]);
  };
  const calls = [], contexts = [], logs = [];
  let handler = async () => ({ workflowStage: 'awaiting_authority' });
  const signer = createTenantContextSigner('a'.repeat(64));
  const options = {
    db: { query }, tenantPool: { connect() { throw new Error('Fixture execution is injected'); } }, network: 'devnet',
    contextSigner: { create(claims) { const context = signer.create(claims); contexts.push(context.claims); return context; } },
    createTenantServices(scoped) {
      return { deps: { db: scoped }, tenantWithdrawals: { async submit(input, opts) {
        calls.push({ input, opts }); return handler(input, opts);
      } } };
    },
    log(event, details) { logs.push({ event, details }); }
  };
  return { query, insert, calls, contexts, logs, options, setHandler(fn) { handler = fn; } };
}

test('durable pending request completes after approval without a client, including API restart', async t => {
  const f = await fixture(t);
  await f.insert(1);
  const first = createAuthorityWithdrawalContinuation(f.options);
  assert.equal((await first.scan()).waiting, 1);
  assert.equal(f.calls[0].opts.resumeOnly, true);
  assert.equal(f.calls[0].input.amountSol, '0.000100001');
  assert.equal(f.contexts[0].tenantId, '42');
  assert.equal(f.contexts[0].credentialId, '7');
  // Independent approval becomes available after the submitting client exits.
  f.setHandler(async (input, opts) => {
    await opts.assertOwnership();
    await f.query(`UPDATE api_idempotency_keys SET status='completed',workflow_stage='completed',
      transaction_signature='fixture-signature' WHERE idempotency_key=$1`, [input.idempotencyKey]);
    return { sent: true, signature: 'fixture-signature' };
  });
  const restarted = createAuthorityWithdrawalContinuation(f.options);
  assert.equal((await restarted.scan()).continued, 1);
  assert.equal((await restarted.scan()).checked, 0);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0].input, f.calls[1].input);
});

test('real PostgreSQL discovery excludes signed, uncertain, expired and wrong-network requests', async t => {
  const f = await fixture(t);
  for (let id = 1; id <= 6; id++) await f.insert(id);
  await f.query("UPDATE api_idempotency_keys SET transaction_signature='saved' WHERE id=1");
  await f.query("UPDATE api_idempotency_keys SET workflow_stage='reconciliation_required' WHERE id=2");
  await f.query("UPDATE tenant_withdrawal_approvals SET expires_at=now()-interval '1 second' WHERE approval_reference='fixture-withdrawal-3'");
  await f.query("UPDATE api_idempotency_keys SET network='mainnet-beta' WHERE id=4");
  await f.query("UPDATE api_idempotency_keys SET status='failed' WHERE id=5");
  assert.equal((await createAuthorityWithdrawalContinuation(f.options).scan()).checked, 1);
  assert.equal(f.calls[0].input.idempotencyKey, 'fixture-withdrawal-6');
});

test('inactive tenant, revoked or expired credential and removed submit scope prevent continuation', async t => {
  const f = await fixture(t); await f.insert(1);
  for (const sql of ["UPDATE tenants SET status='inactive'", "UPDATE tenant_api_credentials SET revoked_at=now()",
    "UPDATE tenant_api_credentials SET expires_at=now()-interval '1 second'",
    "UPDATE tenant_api_credentials SET scopes=ARRAY['withdrawals:read']"]) {
    await f.query(sql);
    assert.equal((await createAuthorityWithdrawalContinuation(f.options).scan()).checked, 0);
    await f.query("UPDATE tenants SET status='active'");
    await f.query("UPDATE tenant_api_credentials SET revoked_at=NULL,expires_at=NULL,scopes=ARRAY['withdrawals:submit']");
  }
  assert.equal(f.calls.length, 0);
});

test('credential is rechecked at the signing boundary, not only at queue discovery', async t => {
  const f = await fixture(t); await f.insert(1);
  f.setHandler(async (_input, opts) => {
    await f.query('UPDATE tenant_api_credentials SET revoked_at=now()');
    await opts.assertOwnership();
    assert.fail('Must not reach signer');
  });
  assert.equal((await createAuthorityWithdrawalContinuation(f.options).scan()).failed, 1);
  assert.equal(f.logs[0].details.code, 'WITHDRAWAL_CREDENTIAL_REVOKED');
});

test('signer uncertainty is never automatically resubmitted on another worker cycle', async t => {
  const f = await fixture(t); await f.insert(1);
  f.setHandler(async () => {
    await f.query("UPDATE api_idempotency_keys SET workflow_stage='reconciliation_required' WHERE id=1");
    throw Object.assign(new Error('Uncertain signer outcome'), { code: 'WITHDRAWAL_RECONCILIATION_REQUIRED' });
  });
  const worker = createAuthorityWithdrawalContinuation(f.options);
  assert.equal((await worker.scan()).failed, 1);
  assert.equal((await worker.scan()).checked, 0);
  assert.equal(f.calls.length, 1);
});

test('corrupt bindings fail closed and worker ownership loss prevents dispatch', async t => {
  const f = await fixture(t); await f.insert(1);
  await f.query('UPDATE api_idempotency_keys SET amount_lamports=200001');
  assert.equal((await createAuthorityWithdrawalContinuation(f.options).scan()).failed, 1);
  assert.equal(f.calls.length, 0);
  await assert.rejects(createAuthorityWithdrawalContinuation(f.options).scan({ assertOwnership() {
    throw Object.assign(new Error('Lock lost'), { code: 'WORKER_LOCK_LOST' });
  } }), { code: 'WORKER_LOCK_LOST' });
  assert.equal(f.calls.length, 0);
});

test('keyset batches do not starve later requests behind pending approvals', async t => {
  const f = await fixture(t);
  for (let id = 1; id <= 3; id++) await f.insert(id);
  const worker = createAuthorityWithdrawalContinuation({ ...f.options, batchSize: 1 });
  for (let i = 0; i < 5; i++) await worker.scan();
  assert.deepEqual(f.calls.map(c => c.input.idempotencyKey),
    [1, 2, 3, 1].map(id => `fixture-withdrawal-${id}`));
});
