import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { PGlite } from '@electric-sql/pglite';
import { inspectExpiredSignedWithdrawal, resolveExpiredSignedWithdrawal, EXPIRY_RESOLUTION_CODE } from '../src/core/withdrawals/expired-signed-withdrawal.js';
import { CUSTODY_GENESIS } from '../src/infrastructure/security/custody-network.js';
import { createAutomaticExpiryService } from '../src/core/withdrawals/automatic-expiry.service.js';

const now = Date.now();
const endpoints = ['https://primary.example/rpc', 'https://independent.example/rpc'];
function base58(buffer) {
  let n = BigInt('0x' + buffer.toString('hex')), result = '', alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  while (n > 0n) { result = alphabet[Number(n % 58n)] + result; n /= 58n; }
  for (const byte of buffer) { if (byte !== 0) break; result = '1' + result; }
  return result;
}
function fixtureRow() {
  const from = Keypair.generate(), to = Keypair.generate().publicKey;
  const tx = new Transaction({ feePayer: from.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() })
    .add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: 100000 }));
  tx.sign(from);
  const message = tx.serializeMessage();
  return { id: '1', tenant_id: '1', idempotency_key: 'expired-withdrawal-fixture-001', approval_reference: 'expired-approval-fixture-001',
    operation: 'withdrawal', network: 'mainnet-beta', status: 'processing', workflow_stage: 'reconciliation_required',
    wallet_public_key: from.publicKey.toBase58(), to_public_key: to.toBase58(), amount_lamports: '100000',
    transaction_signature: base58(tx.signature), created_at: new Date(now - 3600000),
    signing_context: { operation: 'sign', tenantId: '1', intentId: 'expired-withdrawal-fixture-001', network: 'mainnet-beta',
      message: message.toString('base64'), messageSha256: createHash('sha256').update(message).digest('hex') } };
}
function rpcFixture(overrides = {}) {
  const calls = [];
  const rpc = async (endpoint, method, params) => {
    calls.push({ endpoint, method, params });
    if (Object.hasOwn(overrides, method)) return typeof overrides[method] === 'function' ? overrides[method](endpoint) : overrides[method];
    return { getGenesisHash: CUSTODY_GENESIS['mainnet-beta'], isBlockhashValid: { value: false, context: { slot: 1000 } },
      getSignatureStatuses: { value: [null] }, getTransaction: null, getFirstAvailableBlock: 0,
      getSlot: 1100, getBlockTime: Math.floor(now / 1000) - 10 }[method];
  };
  return { rpc, calls };
}

test('signed transfer expiry needs matching signature, two canonical archives, absence and fresh finalized evidence', async () => {
  const row = fixtureRow(), f = rpcFixture();
  const proof = await inspectExpiredSignedWithdrawal({ row, endpoints, rpc: f.rpc, now: () => now });
  assert.equal(proof.snapshots.length, 2);
  assert.equal(proof.signature, row.transaction_signature);
  assert.notEqual(proof.snapshots[0].endpointOriginSha256, proof.snapshots[1].endpointOriginSha256);
  assert.ok(f.calls.every(call => !['sendTransaction', 'simulateTransaction'].includes(call.method)));
  for (const override of [
    { getGenesisHash: CUSTODY_GENESIS.devnet }, { isBlockhashValid: { value: true, context: { slot: 1000 } } },
    { getSignatureStatuses: { value: [{ confirmationStatus: 'confirmed' }] } }, { getSignatureStatuses: {} },
    { getTransaction: { meta: { err: null } } }, { getFirstAvailableBlock: 500 },
    { getSlot: 900 }, { getBlockTime: Math.floor(now / 1000) - 4000 },
    { getBlockTime: null }, { getTransaction: endpoint => endpoint.includes('independent') ? {} : null }
  ]) {
    await assert.rejects(inspectExpiredSignedWithdrawal({ row, endpoints, rpc: rpcFixture(override).rpc, now: () => now }));
  }
  await assert.rejects(inspectExpiredSignedWithdrawal({ row: { ...row, amount_lamports: '200000' }, endpoints, rpc: f.rpc, now: () => now }));
  await assert.rejects(inspectExpiredSignedWithdrawal({ row: { ...row, created_at: new Date(now) }, endpoints, rpc: f.rpc, now: () => now }));
  await assert.rejects(inspectExpiredSignedWithdrawal({ row, endpoints: [endpoints[0], endpoints[0] + '/other'], rpc: f.rpc, now: () => now }));
  await assert.rejects(inspectExpiredSignedWithdrawal({ row, endpoints, rpc: async () => { throw new Error('RPC offline'); }, now: () => now }));
});

async function database(t) {
  const pg = new PGlite(); t.after(() => pg.close());
  const row = fixtureRow();
  await pg.exec(`CREATE TABLE api_idempotency_keys(id bigserial PRIMARY KEY,tenant_id bigint,idempotency_key text,
    approval_reference text,status text,operation text,network text,wallet_public_key text,to_public_key text,
    amount_lamports numeric,transaction_signature text,signing_context jsonb,created_at timestamptz,updated_at timestamptz,
    tenant_credential_id bigint, request_hash text, response_json jsonb);
    CREATE TABLE tenant_withdrawal_approvals(tenant_id bigint,approval_reference text,expires_at timestamptz);
    CREATE TABLE blockchain_transactions(signature text);
    CREATE TABLE withdrawal_reconciliation_events(id bigserial PRIMARY KEY,tenant_id bigint,idempotency_key text,network text,
      signature text,outcome text,details jsonb,checked_at timestamptz DEFAULT now());
    CREATE TABLE operational_events(id bigserial PRIMARY KEY,event_id uuid UNIQUE,tenant_id bigint,event_type text,network text,
      wallet_public_key text,hd_wallet_id bigint,payload jsonb);
    CREATE TABLE webhook_outbox(id bigserial PRIMARY KEY,event_id uuid UNIQUE,event_type text,tenant_id bigint,
      wallet_public_key text,hd_wallet_id bigint,network text,payload jsonb,max_attempts int);`);
  const oldIntegrity = await readFile(new URL('../migrations/0015_ledger_atomicity.sql', import.meta.url), 'utf8');
  const integrityStart = oldIntegrity.indexOf('CREATE OR REPLACE FUNCTION enforce_idempotency_reservation_integrity()');
  await pg.exec(oldIntegrity.slice(integrityStart, oldIntegrity.indexOf('COMMENT ON INDEX', integrityStart)));
  await pg.exec(await readFile(new URL('../migrations/0026_withdrawal_signing_workflow.sql', import.meta.url), 'utf8'));
  await pg.query(`INSERT INTO api_idempotency_keys(tenant_id,idempotency_key,approval_reference,status,operation,network,
    wallet_public_key,to_public_key,amount_lamports,transaction_signature,signing_context,created_at,updated_at,workflow_stage)
    VALUES(1,$1,$2,'processing','withdrawal','mainnet-beta',$3,$4,100000,$5,$6,$7,$7,'reconciliation_required')`,
  [row.idempotency_key, row.approval_reference, row.wallet_public_key, row.to_public_key, row.transaction_signature, row.signing_context, row.created_at]);
  const query = async (sql, params) => { const r = await pg.query(sql, params); return { ...r, rowCount: r.rows.length || r.affectedRows || 0 }; };
  let failAudit = false;
  const db = { async connect() { return { async query(sql, params) {
    if (failAudit && String(sql).includes('INSERT INTO operational_events')) throw new Error('Audit unavailable');
    return query(sql, params);
  }, release() {} }; } };
  // Exercise the exact old production trigger: it blocks this signed failure.
  await assert.rejects(query("UPDATE api_idempotency_keys SET status='failed'"), { code: '23514' });
  await pg.exec(await readFile(new URL('../migrations/0028_signed_withdrawal_failure_evidence.sql', import.meta.url), 'utf8'));
  await pg.exec(await readFile(new URL('../migrations/0029_automatic_signed_expiry.sql', import.meta.url), 'utf8'));
  // New migration still rejects status changes without matching evidence.
  await assert.rejects(query("UPDATE api_idempotency_keys SET status='failed'"), { code: '23514' });
  const rpc = rpcFixture();
  const options = { db, tenantId: '1', idempotencyKey: row.idempotency_key, endpoints, rpc: rpc.rpc,
    now: () => now, lockWallet: async () => {} };
  return { pg, row, query, rpc, options, failAudit() { failAudit = true; } };
}

test('check-only leaves reservation intact; audited resolution frees it while preserving signature and history', async t => {
  const f = await database(t);
  assert.equal((await resolveExpiredSignedWithdrawal(f.options)).applied, false);
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'processing');
  assert.equal((await f.query('SELECT * FROM withdrawal_reconciliation_events')).rowCount, 0);
  const result = await resolveExpiredSignedWithdrawal({ ...f.options, apply: true });
  assert.equal(result.status, 'failed');
  const saved = (await f.query('SELECT * FROM api_idempotency_keys')).rows[0];
  assert.equal(saved.transaction_signature, f.row.transaction_signature);
  assert.deepEqual(saved.signing_context, f.row.signing_context);
  assert.equal(saved.last_error_code, EXPIRY_RESOLUTION_CODE);
  assert.equal(saved.workflow_history.at(-1).signature, f.row.transaction_signature);
  assert.equal(saved.workflow_history.at(-1).status, 'failed');
  const events = (await f.query('SELECT * FROM withdrawal_reconciliation_events')).rows;
  assert.equal(events.length, 1); assert.equal(events[0].outcome, 'unknown');
  assert.equal(events[0].details.resolvedStatus, 'failed');
  assert.equal(events[0].details.snapshots.length, 2);
  for (const table of ['operational_events', 'webhook_outbox']) assert.equal((await f.query('SELECT * FROM ' + table)).rowCount, 1);
  assert.equal((await resolveExpiredSignedWithdrawal({ ...f.options, apply: true })).alreadyResolved, true);
  assert.equal((await f.query('SELECT * FROM withdrawal_reconciliation_events')).rowCount, 1);
});

test('automatic expiry resolves a proven expired signed intent even while its original approval is live', async t => {
  const f = await database(t);
  await f.query('INSERT INTO tenant_withdrawal_approvals VALUES(1,$1,$2)', [f.row.approval_reference, new Date(now + 600000)]);
  const resolve = createAutomaticExpiryService({ db: f.options.db, endpoints, rpc: f.rpc.rpc, now: () => now });
  const result = await resolve(f.row, async () => {});
  assert.equal(result.resolved, true);
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'failed');
  assert.equal((await f.query('SELECT count(*)::int AS n FROM webhook_outbox')).rows[0].n, 1);
});

test('automatic expiry retains the reservation for a freshly saved signature or unavailable RPC', async t => {
  const f = await database(t);
  await f.query('UPDATE api_idempotency_keys SET updated_at=$1', [new Date(now - 1000)]);
  const resolve = createAutomaticExpiryService({ db: f.options.db, endpoints, rpc: f.rpc.rpc, now: () => now });
  assert.equal((await resolve(f.row, async () => {})).resolved, false);
  assert.equal(f.rpc.calls.length, 0);
  await f.query('UPDATE api_idempotency_keys SET updated_at=$1', [f.row.created_at]);
  const unavailable = createAutomaticExpiryService({ db: f.options.db, endpoints, rpc: async () => { throw new Error('offline'); }, now: () => now });
  assert.equal((await unavailable(f.row, async () => {})).resolved, false);
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'processing');
  assert.equal((await f.query('SELECT count(*)::int AS n FROM webhook_outbox')).rows[0].n, 0);
});

test('audit failure rolls back status, history and reconciliation evidence atomically', async t => {
  const f = await database(t); f.failAudit();
  await assert.rejects(resolveExpiredSignedWithdrawal({ ...f.options, apply: true }));
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'processing');
  assert.equal((await f.query('SELECT * FROM withdrawal_reconciliation_events')).rowCount, 0);
});

test('unexpired original approval and any existing ledger evidence forbid resolution', async t => {
  const f = await database(t);
  await f.query("INSERT INTO tenant_withdrawal_approvals VALUES(1,$1,now()+interval '1 hour')", [f.row.approval_reference]);
  await assert.rejects(resolveExpiredSignedWithdrawal({ ...f.options, apply: true }), /ORIGINAL_APPROVAL_NOT_EXPIRED/);
  await f.query('DELETE FROM tenant_withdrawal_approvals');
  await f.query('INSERT INTO blockchain_transactions VALUES($1)', [f.row.transaction_signature]);
  await assert.rejects(resolveExpiredSignedWithdrawal({ ...f.options, apply: true }), /EXISTING_LEDGER_EVIDENCE/);
  assert.equal(f.rpc.calls.length, 0);
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'processing');
});

test('production integrity guard requires correct evidence and keeps ordinary runtime updates isolated', async t => {
  const f = await database(t);
  const proof = await inspectExpiredSignedWithdrawal({ row: f.row, endpoints, rpc: f.rpc.rpc, now: () => now });
  const details = { ...proof, code: EXPIRY_RESOLUTION_CODE, resolvedStatus: 'failed' };
  for (const change of [d => { d.signature = 'wrong'; }, d => { d.messageSha256 = '0'.repeat(64); },
    d => { d.snapshots.pop(); }, d => { d.snapshots[1].endpointOriginSha256 = d.snapshots[0].endpointOriginSha256; },
    d => { d.snapshots[0].blockhashValid = true; }]) {
    const invalid = structuredClone(details); change(invalid);
    await f.query('BEGIN');
    await f.query(`INSERT INTO withdrawal_reconciliation_events(tenant_id,idempotency_key,network,signature,outcome,details)
      VALUES(1,$1,'mainnet-beta',$2,'unknown',$3)`, [f.row.idempotency_key, f.row.transaction_signature, invalid]);
    await assert.rejects(f.query(`UPDATE api_idempotency_keys SET status='failed',last_error_code=$1`, [EXPIRY_RESOLUTION_CODE]), { code: '23514' });
    await f.query('ROLLBACK');
  }
  // A restricted runtime does not need reconciliation-table read privileges
  // for normal lifecycle writes; the signed-failure evidence branch is nested.
  await f.pg.exec(`CREATE ROLE restricted_runtime; GRANT SELECT,UPDATE ON api_idempotency_keys TO restricted_runtime; SET ROLE restricted_runtime;`);
  await f.query("UPDATE api_idempotency_keys SET workflow_stage='signed'");
  await f.pg.exec('RESET ROLE');
  await assert.rejects(f.query("UPDATE api_idempotency_keys SET amount_lamports=200000"), { code: '23514' });
  // Finalized on-chain failures use their own explicit reconciliation proof.
  await f.query(`INSERT INTO withdrawal_reconciliation_events(tenant_id,idempotency_key,network,signature,outcome,details)
    VALUES(1,$1,'mainnet-beta',$2,'finalized_failure',$3)`, [f.row.idempotency_key, f.row.transaction_signature,
    { confirmationStatus: 'finalized', transactionError: { InstructionError: [0, 'Custom'] } }]);
  await f.query("UPDATE api_idempotency_keys SET status='failed'");
  assert.equal((await f.query('SELECT status FROM api_idempotency_keys')).rows[0].status, 'failed');
});
