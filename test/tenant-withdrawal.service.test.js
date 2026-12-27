import { createRemoteWalletSigner } from '../src/infrastructure/security/remote-wallet-signer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantWithdrawalService } from '../src/core/withdrawals/tenant-withdrawal.service.js';
import { hashTenantWithdrawalRequest } from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

const SENDER = '11111111111111111111111111111111';
const RECIPIENT = 'Stake11111111111111111111111111111111111111';

test('trusted preparation failure releases only before the signer invocation boundary', async () => {
  for (const started of [false, true]) {
    const db = walletDb(); let signerCalls = 0;
    const service = createTenantWithdrawalService({ db, network: 'devnet', cipher: {},
      tenantWithdrawalPolicy: { async authorize() { return true; } },
      remoteWalletSigner: { forWallet() { return async () => { signerCalls++; }; } },
      rpc: { supportsPreparationBoundary: true,
        getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }),
        async estimateTransfer() { return {}; },
        async sendSolWithSigner(options) { if (started) await options.onSigningStarted(); throw new Error('RPC preparation failed'); }
      } });
    await assert.rejects(service.submit({ tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-boundary-001',
      fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1', approvalReference: 'partner-approval-boundary' }));
    assert.equal(signerCalls, 0);
    assert.equal(db.calls.some(x => x.query.includes("SET status = 'failed'")), !started);
    assert.equal(db.calls.some(x => x.query.includes("workflow_stage='reconciliation_required'")), started);
  }
});

function walletDb({ account = true, parent = true, activeSweep = false, accountIndex = 0, childZero = RECIPIENT } = {}) {
  const calls = [];
  const db = {
    calls,
    async connect() { return { query: (sql, params) => db.query(sql, params), release() {} }; },
    async query(sql, params) {
      const query = String(sql);
      calls.push({ query, params });
      if (query === 'BEGIN' || query === 'COMMIT' || query === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (query.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }], rowCount: 1 };
      if (query.includes('FROM sweep_jobs')) return activeSweep ? { rows: [{ id: '71' }], rowCount: 1 } : { rows: [], rowCount: 0 };
      if (query.includes('FROM wallet_accounts')) {
        return account ? { rows: [{
          id: '10', tenant_id: '42', hd_wallet_id: '7', public_key: query.includes('account_index = $3') ? childZero : SENDER,
          account_index: query.includes('account_index = $3') ? 0 : accountIndex, derivation_path: "m/44'/501'/0'/0'",
          wallet_type: 'hd_child', network: 'devnet', status: 'active',
          created_at: new Date(), updated_at: new Date()
        }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (query.includes('FROM hd_wallets')) {
        return parent ? { rows: [{
          id: '7', owner_id: null, label: 'tenant-root', network: 'devnet',
          derivation_scheme: 'solana-bip44', derivation_path_template: "m/44'/501'/{account}'/0'",
          mnemonic_encrypted: 'cipher', mnemonic_iv: 'iv', mnemonic_auth_tag: 'tag',
          encryption_key_version: 1, next_account_index: 1, status: 'active',
          phrase_provisioned_at: new Date(), recovery_token_hash: null,
          recovery_token_expires_at: null, created_at: new Date(), updated_at: new Date()
        }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (query.includes('SELECT status, workflow_stage, transaction_signature')) return { rows: [], rowCount: 0 };
      if (query.includes('INSERT INTO api_idempotency_keys')) {
        return { rows: [{ id: '900' }], rowCount: 1 };
      }
      if (query.includes('UPDATE api_idempotency_keys')) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error('Unexpected SQL: ' + query);
    }
  };
  return db;
}

test('tenant withdrawal history and detail queries always constrain tenant ownership', async () => {
  const calls = [];
  const db = {
    async connect() { throw new Error('connection should not be needed'); },
    async query(sql, params) {
      calls.push({ query: String(sql), params });
      return { rows: [{
        idempotency_key: 'tenant-withdrawal-key-001', status: 'processing', network: 'devnet',
        wallet_public_key: SENDER, to_public_key: RECIPIENT, amount_lamports: '1000',
        transaction_signature: null, approval_reference: 'partner-approval-001',
        response_json: null, created_at: new Date(), updated_at: new Date()
      }], rowCount: 1 };
    }
  };
  const service = createTenantWithdrawalService({
    db, network: 'devnet', cipher: {},
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { return {}; }, async sendSolWithSigner() { throw new Error('unused'); } }
  });
  const history = await service.list({ tenantId: '42', limit: 10, offset: 5 });
  const detail = await service.get({ tenantId: '42', idempotencyKey: 'tenant-withdrawal-key-001' });
  assert.equal(history.items[0].status, 'processing');
  assert.equal(detail.idempotencyKey, 'tenant-withdrawal-key-001');
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.query.includes('WHERE tenant_id = $1')));
  assert.ok(calls.every((call) => call.params[0] === '42'));
});
test('tenant withdrawal policy denial fails its idempotency reservation and never signs', async () => {
  const db = walletDb();
  let policyCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    tenantWithdrawalPolicy: { async authorize(input) { policyCalls += 1; assert.equal(input.tenantId, '42'); return false; } },
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { return {}; }, async sendSolWithSigner() { throw new Error('must not sign'); } }
  });
  await assert.rejects(() => service.submit({
    tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-key-001',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1',
    approvalReference: 'partner-approval-001'
  }), (error) => error.code === 'WITHDRAWAL_NOT_AUTHORIZED');
  assert.equal(policyCalls, 1);
  assert.equal(db.calls.some(({ query }) => query.includes('INSERT INTO api_idempotency_keys')), true);
  assert.equal(db.calls.some(({ query }) => query.includes("SET status = 'failed'")), true);
});

test('tenant withdrawal fails closed when no trusted policy provider is configured', async () => {
  const db = walletDb();
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { return {}; }, async sendSolWithSigner() { throw new Error('must not sign'); } }
  });
  await assert.rejects(() => service.submit({
    tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-key-001',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1',
    approvalReference: 'partner-approval-001'
  }), (error) => error.code === 'WITHDRAWAL_POLICY_UNAVAILABLE' && error.statusCode === 503);
  assert.equal(db.calls.some(({ query }) => query.includes('INSERT INTO api_idempotency_keys')), false);
});
test('tenant withdrawal estimate resolves both child and parent within the authenticated tenant', async () => {
  const db = walletDb();
  let rpcCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { rpcCalls += 1; return { sufficientBalance: true }; }, async sendSolWithSigner() { throw new Error('must not send'); } }
  });
  const result = await service.estimate({
    tenantId: '42', fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1'
  });
  assert.equal(result.sufficientBalance, true);
  assert.equal(rpcCalls, 1);
  assert.ok(db.calls.every(({ params }) => params[0] === '42'));
  assert.equal(db.calls.length, 2);
});

test('tenant withdrawal estimate does not fall back to a wallet owned by another tenant', async () => {
  const db = walletDb({ account: false });
  let rpcCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { rpcCalls += 1; return {}; }, async sendSolWithSigner() { throw new Error('must not send'); } }
  });
  await assert.rejects(
    () => service.estimate({ tenantId: '42', fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1' }),
    (error) => error.code === 'WALLET_ACCOUNT_NOT_FOUND'
  );
  assert.equal(rpcCalls, 0);
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].query, /tenant_id = \$1/);
});

test('tenant withdrawal refuses inactive parent wallets before any RPC request', async () => {
  const db = walletDb();
  const original = db.query;
  db.query = async (sql, params) => {
    const result = await original(sql, params);
    if (String(sql).includes('FROM hd_wallets') && result.rows[0]) result.rows[0].status = 'disabled';
    return result;
  };
  let rpcCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { rpcCalls += 1; return {}; }, async sendSolWithSigner() { throw new Error('must not send'); } }
  });
  await assert.rejects(
    () => service.estimate({ tenantId: '42', fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1' }),
    (error) => error.code === 'WALLET_NOT_ACTIVE'
  );
  assert.equal(rpcCalls, 0);
});

test('tenant withdrawal maps wallet-level in-flight uniqueness to a conflict without signing', async () => {
  const db = walletDb();
  const originalQuery = db.query.bind(db);
  db.query = async (sql, params) => {
    if (String(sql).includes('INSERT INTO api_idempotency_keys')) {
      const error = new Error('duplicate key violates uq_withdrawal_one_processing_per_tenant_wallet');
      error.code = '23505';
      error.constraint = 'uq_withdrawal_one_processing_per_tenant_wallet';
      throw error;
    }
    return originalQuery(sql, params);
  };
  let signCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    tenantWithdrawalPolicy: { async authorize() { return true; } },
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }),
      async estimateTransfer() { return {}; },
      async sendSolWithSigner() { signCalls += 1; throw new Error('must not sign'); }
    }
  });

  await assert.rejects(() => service.submit({
    tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-key-002',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1',
    approvalReference: 'partner-approval-002'
  }), (error) => error.code === 'WALLET_WITHDRAWAL_IN_PROGRESS' && error.statusCode === 409);
  assert.equal(signCalls, 0);
});

test('tenant withdrawal is rejected while a wallet sweep is active', async () => {
  const db = walletDb({ activeSweep: true });
  let signCalls = 0;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {},
    tenantWithdrawalPolicy: { async authorize() { return true; } },
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), async estimateTransfer() { return {}; }, async sendSolWithSigner() { signCalls += 1; } }
  });
  await assert.rejects(() => service.submit({
    tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-key-003',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1',
    approvalReference: 'partner-approval-003'
  }), (error) => error.code === 'WALLET_OPERATION_IN_PROGRESS' && error.statusCode === 409);
  assert.equal(signCalls, 0);
});

test('remote tenant withdrawal uses public context and propagates signer failure without local decryption', async () => {
  const db = walletDb();
  const failure = new Error('independent signer unavailable');
  let signed = false;
  const service = createTenantWithdrawalService({
    db, network: 'devnet', commitment: 'confirmed', cipher: {
      decrypt() { throw new Error('remote custody must not decrypt in Node'); }
    },
    tenantWithdrawalPolicy: { async authorize() { return true; } },
    remoteWalletSigner: {
      forWallet(context) {
        assert.equal(context.tenantId, '42');
        assert.equal(context.hdWalletId, '7');
        assert.equal(context.intentId, 'tenant-withdrawal-key-001');
        return async () => { signed = true; throw failure; };
      }
    },
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }),
      async estimateTransfer() { return {}; },
      async sendSolWithSigner(options) {
        assert.equal(options.getKeypair, undefined);
        return options.signMessage(Buffer.from('public message'));
      }
    }
  });
  await assert.rejects(() => service.submit({
    tenantId: '42', credentialId: '1', idempotencyKey: 'tenant-withdrawal-key-001',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1',
    approvalReference: 'partner-approval-001'
  }), (error) => error === failure);
  assert.equal(signed, true);
});

for (const code of ['AUTHORITY_REJECTED', 'AUTHORITY_UNAVAILABLE', 'AUTHORITY_APPROVAL_PENDING']) {
  test('pre-signer boundary: '+code+' never calls Rust or enters ambiguous recovery', async () => {
    const db=walletDb();let signerCalls=0;
    const remote=createRemoteWalletSigner({signer:{async signMessage(){signerCalls++;}},authorize:async()=>{const error=new Error('authority result');error.code=code;throw error;}});
    const service=createTenantWithdrawalService({db,network:'devnet',commitment:'confirmed',cipher:{},
      tenantWithdrawalPolicy:{async authorize(){return true;}},remoteWalletSigner:remote,
      rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }),async estimateTransfer(){return {};},async sendSolWithSigner({signMessage}){return signMessage(Buffer.alloc(150));}}});
    const send=()=>service.submit({tenantId:'42',credentialId:'1',idempotencyKey:'tenant-withdrawal-key-review',fromPublicKey:SENDER,toPublicKey:RECIPIENT,amountSol:'0.1',approvalReference:'partner-approval-review'});
    if(code==='AUTHORITY_APPROVAL_PENDING'){
      const result=await send();assert.equal(result.requiresAuthorityApproval,true);assert.equal(result.signature,null);
      assert.equal(db.calls.some(({query})=>query.includes("SET status = 'failed'")),false);
    }else{
      await assert.rejects(send,error=>error.code===code&&error.statusCode===409);
      assert.equal(db.calls.some(({query,params})=>query.includes("SET status = 'failed'")&&params[3]===code),true);
    }
    assert.equal(signerCalls,0);
    assert.equal(db.calls.some(({query})=>query.includes("workflow_stage='reconciliation_required'")),false);
  });
}

test('only the same credential can atomically resume an explicitly pending authority request', async()=>{
  for(const credentialId of ['1','2']){
    const db=walletDb(),original=db.query.bind(db);let savedHash,called=false;
    db.query=async(sql,params)=>{
      const query=String(sql);
      if(query.includes('INSERT INTO api_idempotency_keys')){savedHash=params[4];return {rows:[],rowCount:0};}
      if(query.includes('SELECT id, request_hash, status'))return {rowCount:1,rows:[{id:'900',tenant_credential_id:'1',workflow_stage:'awaiting_authority',request_hash:savedHash,status:'processing',wallet_public_key:SENDER,approval_reference:'partner-approval-review',operation:'withdrawal',network:'devnet',to_public_key:RECIPIENT,amount_lamports:'100000000'}]};
      if(query.includes("workflow_stage='reserved'"))return {rows:[{id:'900'}],rowCount:1};
      return original(sql,params);
    };
    const remote=createRemoteWalletSigner({signer:{async signMessage(){throw new Error('must not sign');}},authorize:async()=>{const error=new Error('still pending');error.code='AUTHORITY_APPROVAL_PENDING';throw error;}});
    const service=createTenantWithdrawalService({db,network:'devnet',commitment:'confirmed',cipher:{},remoteWalletSigner:remote,
      tenantWithdrawalPolicy:{async authorize(input){called=true;assert.equal(input.resume,true);return true;}},
      rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }),async estimateTransfer(){return {};},async sendSolWithSigner({signMessage}){return signMessage(Buffer.alloc(150));}}});
    const send=()=>service.submit({tenantId:'42',credentialId,idempotencyKey:'tenant-withdrawal-key-review',fromPublicKey:SENDER,toPublicKey:RECIPIENT,amountSol:'0.1',approvalReference:'partner-approval-review'});
    if(credentialId==='1'){assert.equal((await send()).requiresAuthorityApproval,true);assert.equal(called,true);}
    else{await assert.rejects(send,error=>error.code==='IDEMPOTENCY_IN_PROGRESS');assert.equal(called,false);}
  }
});

test('server continuation cannot create a new reservation, or resume a signed, terminal or ambiguous request', async () => {
  const input = { tenantId: '42', credentialId: '1', idempotencyKey: 'server-continuation-001',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1', approvalReference: 'server-review-001' };
  for (const state of [null, ['completed', 'completed', 'signature'], ['failed', 'authority_review_expired', null],
    ['processing', 'signing', null], ['processing', 'reconciliation_required', null],
    ['processing', 'awaiting_authority', 'signature']]) {
    const db = walletDb(), original = db.query.bind(db);
    db.query = async (sql, params) => {
      if (String(sql).includes('SELECT id, request_hash, status')) return { rowCount: state ? 1 : 0, rows: state ? [{
        id: '900', tenant_credential_id: '1', status: state[0], workflow_stage: state[1], transaction_signature: state[2],
        request_hash: hashTenantWithdrawalRequest({ ...input, amountLamports: '100000000', network: 'devnet' }),
        approval_reference: input.approvalReference, operation: 'withdrawal', wallet_public_key: SENDER,
        to_public_key: RECIPIENT, amount_lamports: '100000000', network: 'devnet'
      }] : [] };
      return original(sql, params);
    };
    const service = createTenantWithdrawalService({ db, network: 'devnet', cipher: {},
      tenantWithdrawalPolicy: { authorize() { assert.fail('Must not authorize this state'); } },
      rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), estimateTransfer() {}, sendSolWithSigner() { assert.fail('Must not sign'); } }
    });
    await assert.rejects(service.submit(input, { resumeOnly: true }));
    assert.equal(db.calls.some(c => c.query.includes('INSERT INTO api_idempotency_keys')), false);
  }
});

test('racing client and server continuation elect one sender; policy is rechecked and signature saved before broadcast', async () => {
  const db = walletDb(), original = db.query.bind(db);
  const input = { tenantId: '42', credentialId: '1', idempotencyKey: 'server-continuation-002',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1', approvalReference: 'server-review-002' };
  let claimed = false, signatures = 0, policyChecks = 0, broadcasts = 0, persisted = false;
  db.query = async (sql, params) => {
    const text = String(sql);
    if (text.includes('INSERT INTO api_idempotency_keys')) return { rows: [], rowCount: 0 };
    if (text.includes('SELECT id, request_hash, status')) return { rowCount: 1, rows: [{ id: '900',
      tenant_credential_id: '1', status: 'processing', workflow_stage: 'awaiting_authority', transaction_signature: null,
      request_hash: hashTenantWithdrawalRequest({ ...input, amountLamports: '100000000', network: 'devnet' }),
      approval_reference: input.approvalReference, operation: 'withdrawal', wallet_public_key: SENDER,
      to_public_key: RECIPIENT, amount_lamports: '100000000', network: 'devnet' }] };
    if (text.includes("workflow_stage='reserved'")) {
      assert.match(text, /transaction_signature IS NULL/);
      if (claimed) return { rows: [], rowCount: 0 };
      claimed = true; return { rows: [{ id: '900' }], rowCount: 1 };
    }
    if (text.includes("workflow_stage = 'signed'")) persisted = true;
    if (text.includes('FROM blockchain_transactions')) return { rows: [], rowCount: 0 };
    if (text.includes('INSERT INTO blockchain_transactions')) return { rows: [{ id: '1', amount_lamports: '100000000', metadata: {} }], rowCount: 1 };
    if (text.includes('INSERT INTO webhook_outbox') || text.includes('INSERT INTO operational_events')) return { rows: [], rowCount: 1 };
    return original(sql, params);
  };
  const remote = createRemoteWalletSigner({ authorize: async () => ({}), signer: {
    async signMessage() { signatures++; return Buffer.alloc(64); }
  } });
  const service = createTenantWithdrawalService({ db, network: 'devnet', cipher: {}, commitment: 'confirmed', remoteWalletSigner: remote,
    tenantWithdrawalPolicy: { async authorize(i) { policyChecks++; assert.equal(i.resume, true); return true; } },
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), estimateTransfer() {}, async sendSolWithSigner(options) {
      await options.signMessage(Buffer.alloc(150));
      await options.onSigned({ signature: 'fixture-signature' });
      assert.equal(persisted, true); broadcasts++;
      await options.onSubmitted();
      return { signature: 'fixture-signature', network: 'devnet', from: SENDER, to: RECIPIENT,
        amountLamports: '100000000', amountSol: '0.1', feeLamports: '5000', feeSol: '0.000005', confirmationStatus: 'confirmed' };
    } }
  });
  const results = await Promise.allSettled([service.submit(input, { resumeOnly: true }), service.submit(input)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === 'IDEMPOTENCY_IN_PROGRESS').length, 1);
  assert.equal(signatures, 1); assert.equal(broadcasts, 1); assert.equal(policyChecks, 1);
});

test('server continuation stops before Rust when worker loses ownership after Authority approval', async () => {
  const db = walletDb(); let signed = false;
  const service = createTenantWithdrawalService({ db, network: 'devnet', cipher: {},
    tenantWithdrawalPolicy: { async authorize() { return true; } },
    remoteWalletSigner: createRemoteWalletSigner({ authorize: async () => ({}), signer: { async signMessage() { signed = true; } } }),
    rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'devnet' }), estimateTransfer() {}, async sendSolWithSigner({ signMessage }) { return signMessage(Buffer.alloc(150)); } }
  });
  await assert.rejects(service.submit({ tenantId: '42', credentialId: '1', idempotencyKey: 'server-continuation-003',
    fromPublicKey: SENDER, toPublicKey: RECIPIENT, amountSol: '0.1', approvalReference: 'server-review-003' },
  { assertOwnership() { throw Object.assign(new Error('Worker lock lost'), { code: 'WORKER_LOCK_LOST' }); } }));
  assert.equal(signed, false);
});


test('Solana nonzero child is bound to own Child 0 before funding, approval or reservation', async () => {
  for (const childZero of [RECIPIENT, 'OtherRootChild0']) {
    const db=walletDb({accountIndex:1,childZero});let rpcCalls=0;
    const service=createTenantWithdrawalService({db,network:'devnet',cipher:{},tenantWithdrawalPolicy:{authorize:async()=>{throw Error('Approval reached');}},
      rpc:{getBalance:async()=>({lamports:'1000000',network:'devnet'}),estimateTransfer:async()=>{rpcCalls++;throw Object.assign(Error('RPC reached'),{code:'RPC_REACHED'});},sendSolWithSigner:async()=>{throw Error('Signing reached');}}});
    const input={tenantId:'42',fromPublicKey:SENDER,toPublicKey:RECIPIENT,amountSol:'0.1'};
    if(childZero===RECIPIENT)await assert.rejects(service.estimate(input),{code:'RPC_REACHED'});
    else {
      await assert.rejects(service.estimate(input),{code:'CHILD_DESTINATION_RESTRICTED'});
      await assert.rejects(service.submit({...input,credentialId:'1',idempotencyKey:'child-guard-test-001',approvalReference:'child-guard-approval'}),{code:'CHILD_DESTINATION_RESTRICTED'});
      assert.equal(rpcCalls,0);assert.equal(db.calls.some(call=>call.query.includes('INSERT INTO api_idempotency_keys')),false);
    }
  }
});
