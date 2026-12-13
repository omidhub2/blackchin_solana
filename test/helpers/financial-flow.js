import assert from 'node:assert/strict';
import { PublicKey, Keypair, Transaction } from '@solana/web3.js';
import { createTenantWithdrawalService } from '../../src/core/withdrawals/tenant-withdrawal.service.js';
import { createTenantWithdrawalPolicyService, hashTenantWithdrawalRequest } from '../../src/core/withdrawals/tenant-withdrawal-policy.service.js';
import { createSweeperService } from '../../src/core/sweeper/sweeper.service.js';
import { createDepositService } from '../../src/core/deposits/deposit.service.js';
import { createDepositScanner } from '../../src/core/deposits/deposit-scanner.service.js';
import * as cursors from '../../src/infrastructure/database/deposit-scanner.repository.js';
import { insertWalletAccountsForTenant } from '../../src/infrastructure/database/tenant-wallet.repository.js';
import { sendSolWithSigner, estimateSolSweep, extractIncomingTransfers, formatLamports } from '../../Solana/solTransfer.js';
import { transferRpc } from '../tools/fund-devnet-wallet.mjs';

/** Exercise the production financial services against the disposable app DB. */
export async function exerciseFinancialFlow({ db, liveRpc, source, destination, remote, approve, fundingSignature, amountLamports }) {
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'app_test');
  await db.query(`INSERT INTO hd_wallets(id,tenant_id,network,derivation_scheme,derivation_path_template,custody_provider,status)
    VALUES(7,42,'devnet','solana-bip44',$1,'rust-remote','active')`, ["m/44'/501'/{account}'/0'"]);
  await insertWalletAccountsForTenant(db, '42', [{ hdWalletId: '7', publicKey: source, accountIndex: 0,
    derivationPath: "m/44'/501'/0'/0'", network: 'devnet', scheme: 'solana-bip44' }]);
  const credential = (await db.query(`INSERT INTO tenant_api_credentials(tenant_id,key_prefix,secret_hash,scopes)
    VALUES(42,'financial_test',$1,ARRAY['withdrawals:submit']) RETURNING id`, [Buffer.alloc(32, 0x55)])).rows[0];
  const policy = createTenantWithdrawalPolicyService({ db, rpc: { getBalance: async address => (liveRpc ? liveRpc.getBalance(new PublicKey(address),'confirmed') : 2000000) } });
  await policy.configurePolicy({ tenantId: '42', enabled: true, maxSingleLamports: '2000000',
    maxDailyLamports: '10000000', maxWeeklyLamports: '70000000', maxDailyCount: 10, maxWeeklyCount: 70, updatedBy: 'test-maker' });
  const allowed = await policy.addDestination({ tenantId: '42', network: 'devnet', destinationPublicKey: destination, createdBy: 'test-maker' });
  await policy.activateDestination({ tenantId: '42', destinationId: allowed.id, approvedBy: 'test-reviewer' });
  await policy.unfreeze({ tenantId: '42', updatedBy: 'test-reviewer' });

  let balance = 2000000;
  const fundSignature = fundingSignature ?? '2'.repeat(88);
  const parsed = (from, to, amount, signature) => ({ slot: 777, blockTime: Math.floor(Date.now() / 1000),
    transaction: { signatures: [signature], message: { instructions: [{ program: 'system', parsed: { type: 'transfer', info: { source: from, destination: to, lamports: amount } } }] } },
    meta: { err: null, fee: 5000, innerInstructions: [] } });
  const transactions = new Map([[fundSignature, parsed(Keypair.generate().publicKey.toBase58(), source, balance, fundSignature)]]);
  const mock = {
    async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 500 }; },
    async getFeeForMessage() { return 5000; }, async getBalance() { return balance; },
    async getBlockHeight() { return 100; }, async getSlot() { return 777; },
    async confirmTransaction() { return { context: { slot: 777 }, value: { err: null } }; }
  };
  const rpc = { ...(liveRpc ? transferRpc(liveRpc) : mock), network: 'devnet', formatLamports, extractIncomingTransfers,
    estimateTransfer: async () => { throw new Error('Submit must use the transfer adapter preflight'); },
    getSlot: () => liveRpc ? liveRpc.getSlot('confirmed') : mock.getSlot(),
    getParsedTransaction: (signature, commitment = 'confirmed') => liveRpc ? liveRpc.getParsedTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 }) : transactions.get(signature),
    getSignatureStatuses: (signatures) => liveRpc ? liveRpc.getSignatureStatuses(signatures, { searchTransactionHistory: true })
      : Promise.resolve({ value: signatures.map((signature) => transactions.has(signature) ? { err: null, confirmationStatus: 'finalized', confirmations: null, slot: 777 } : null) }),
    getRecentSignatures: (address, options) => liveRpc ? liveRpc.getSignaturesForAddress(new PublicKey(address), options, 'confirmed')
      : Promise.resolve(options.until ? [] : [...transactions.keys()].reverse().map((signature) => ({ signature, slot: 777, err: null })))
  };
  rpc.estimateSolSweep = (input) => estimateSolSweep({ ...input, rpcConnection: rpc });
  rpc.sendRawTransaction = async (raw, options) => {
    const tx = Transaction.from(raw);
    assert.equal(tx.verifySignatures(), true);
    const pending = await db.query(`SELECT transaction_signature AS signature FROM api_idempotency_keys
      WHERE tenant_id=42 AND wallet_public_key=$1 AND status='processing' AND transaction_signature IS NOT NULL
      UNION ALL SELECT transaction_signature AS signature FROM sweep_jobs
      WHERE tenant_id=42 AND source_public_key=$1 AND status='submitted'`, [source]);
    assert.equal(pending.rowCount, 1, 'Signed identity must be durable before broadcasting');
    const signature = pending.rows[0].signature;
    if (liveRpc) return liveRpc.sendRawTransaction(raw, options);
    const amount = Number(tx.instructions[0].data.readBigUInt64LE(4));
    balance -= amount + 5000;
    transactions.set(signature, parsed(source, tx.instructions[0].keys[1].pubkey.toBase58(), amount, signature));
    return signature;
  };
  rpc.sendSolWithSigner = (input) => sendSolWithSigner({ ...input, rpcConnection: rpc });
  const deposits = createDepositService({ db, rpc, network: 'devnet', commitment: 'confirmed' });
  const scanner = createDepositScanner({ db, rpc, deposits, cursors, resolveWallets: async () => [{ publicKey: source, hdWalletId: '7', tenantId: '42' }] });
  const scope = `account:${source}`;
  for (let attempt = 0; attempt < 10; attempt++) {
    await scanner.scan({ network: 'devnet', scope });
    if (Number((await db.query("SELECT count(*) FROM blockchain_transactions WHERE signature=$1 AND direction='deposit'", [fundSignature])).rows[0].count) === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await scanner.scan({ network: 'devnet', scope });
  assert.equal(Number((await db.query("SELECT count(*) FROM blockchain_transactions WHERE signature=$1 AND direction='deposit'", [fundSignature])).rows[0].count), 1);

  const approvalReference = 'transfer-approval-0002';
  const idempotencyKey = 'withdrawal-intent-0002';
  await policy.issueApproval({ tenantId: '42', credentialId: String(credential.id), approvalReference,
    walletPublicKey: source, destinationPublicKey: destination, network: 'devnet', amountLamports: String(amountLamports),
    requestHash: hashTenantWithdrawalRequest({ fromPublicKey: source, toPublicKey: destination, amountLamports: String(amountLamports), network: 'devnet', approvalReference }),
    issuer: 'test-reviewer', expiresAt: new Date(Date.now() + 600000) });
  const withdrawals = createTenantWithdrawalService({ db, rpc, network: 'devnet', commitment: 'confirmed',
    remoteWalletSigner: remote, tenantWithdrawalPolicy: policy });
  const input = { tenantId: '42', credentialId: String(credential.id), approvalReference, idempotencyKey,
    fromPublicKey: source, toPublicKey: destination, amountSol: formatLamports(BigInt(amountLamports)) };
  const sent = await withdrawals.submit(input);
  const replay = await withdrawals.submit(input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.signature, sent.signature);
  assert.equal(Number((await db.query("SELECT count(*) FROM blockchain_transactions WHERE signature=$1 AND direction='withdrawal'", [sent.signature])).rows[0].count), 1);
  await assert.rejects(() => withdrawals.submit({ ...input, tenantId: '43' }), (error) => error.code === 'WALLET_ACCOUNT_NOT_FOUND');

  const reconciliationErrors = [];
  const sweeper = createSweeperService({ db, rpc, network: 'devnet', remoteWalletSigner: remote, executionEnabled: true,
    log(event, metadata) { if (event === 'sweep.reconciliation_error') reconciliationErrors.push(metadata); } });
  await sweeper.configurePolicy({ tenantId: '42', destinationPublicKey: destination, enabled: true, executionEnabled: true,
    minSolSweepLamports: '1', retainLamports: '0', maxFeeLamports: '5000' });
  const plan = await sweeper.planSolSweep({ tenantId: '42', sourcePublicKey: source });
  await approve(`sweep-approval-job:${plan.job.id}`, { operation: 'sign', tenantId: '42', hdWalletId: '7', accountIndex: 0,
    network: 'devnet', publicKey: source, toPublicKey: destination, lamports: Number(plan.job.amountRaw), intentId: `sweep-job-intent:${plan.job.id}` });
  const swept = await sweeper.executeSolSweep({ tenantId: '42', jobId: plan.job.id });
  assert.equal(swept.job.status, 'submitted');
  const deadline = Date.now() + 60000;
  let completed = false;
  while (Date.now() < deadline) {
    const result = await sweeper.reconcileSubmittedSweeps();
    assert.equal(result.failed, 0);
    assert.equal(result.underReview, 0);
    assert.deepEqual(reconciliationErrors, []);
    const status = (await db.query('SELECT status FROM sweep_jobs WHERE id=$1', [plan.job.id])).rows[0].status;
    if (status === 'completed') { completed = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.equal(completed, true, 'Sweep must reach independently verified finality');
  assert.equal((await deposits.refreshDeposit(fundSignature, source, '42')).status, 'credited');
  const repeatedSweep = await sweeper.executeSolSweep({ tenantId: '42', jobId: plan.job.id });
  assert.equal(repeatedSweep.replayed, true);
  assert.equal(Number((await db.query("SELECT count(*) FROM blockchain_transactions WHERE direction='sweep' AND wallet_public_key=$1", [source])).rows[0].count), 1);
  console.log(JSON.stringify({ financialFlow: 'passed', depositSignature: fundSignature,
    withdrawalSignature: sent.signature, sweepSignature: swept.job.signature, sweepLamports: plan.job.amountRaw,
    duplicateDepositRows: false, repeatedWithdrawal: 'replayed', repeatedSweep: 'replayed' }));
  return sent;
}
