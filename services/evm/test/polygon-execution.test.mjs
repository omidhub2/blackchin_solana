import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Transaction,Wallet} from 'ethers';
import {createEvmSigner} from '../signer.mjs';
import {createEvmAuthority} from '../authority.mjs';
import {createEvmEngine,createEvmWorker} from '../engine.mjs';
import {issueCapability,verifyCapability} from '../security.mjs';
import {assetId,assertSignedIntent} from '../domain.mjs';
import {grants} from '../provision.mjs';
const networkId='polygon-mainnet',chainId='137',genesis='0x'+'a'.repeat(64);
async function database(kind) {
  const pg = new PGlite();
  await pg.exec(await readFile(new URL('../sql/' + kind + '.sql', import.meta.url), 'utf8'));
  // PGlite has one connection. Production uses PostgreSQL session advisory locks.
  const query = async (sql, params) => {
    if (/SELECT pg_advisory_xact_lock/.test(sql)) return { rows: [] };
    if (/SELECT pg_try_advisory_lock/.test(sql)) return { rows: [{ locked: true }] };
    if (/SELECT pg_advisory_unlock/.test(sql)) return { rows: [] };
    return pg.query(sql, params);
  };
  return { query, exec:sql=>pg.exec(sql), connect: async () => ({ query, release() {} }), close: () => pg.close() };
}
test('private signer persists root/child and native/token signatures; replay and cancellation are safe', async t => {
  const db = await database('signer'); t.after(() => db.close());
  await db.query('INSERT INTO evm_signer_instance(network_id,chain_id) VALUES($1,$2)', [networkId, chainId]);
  const keys = generateKeyPairSync('ed25519'); let now = 1000000;
  // Test cipher only. Production requires Vault envelope encryption.
  const cipher = { encrypt: async (bytes, { aad }) => ({ aad, bytes: bytes.toString('base64') }), decrypt: async (env, { aad }) => { assert.equal(env.aad, aad); return Buffer.from(env.bytes, 'base64'); } };
  const signer = createEvmSigner({ db, networkId, authorityPublicKey: keys.publicKey, cipher, now: () => now });
  const rootId = randomUUID(), base = { tenantId: '1', networkId, chainId, rootId, expiresAt: now + 900000 };
  const execute = context => signer.execute(context, issueCapability(keys.privateKey, context, now + 60000, now));
  const created = await execute({ ...base, id: randomUUID(), operation: 'create' });
  const child = await execute({ ...base, id: randomUUID(), operation: 'derive', accountIndex: 0 });
  assert.equal(child.address, created.firstAddress);
  for (const kind of ['native', 'erc20']) {
    const asset = { kind, ...(kind === 'erc20' ? { contract_address: Wallet.createRandom().address.toLowerCase() } : {}) };
    const to = Wallet.createRandom().address.toLowerCase();
    const { transferCall } = await import('../domain.mjs');
    const call = transferCall(asset, to, '100');
    const tx = Transaction.from({ ...call, chainId: 137n, nonce: 0, gasLimit: 70000n, maxFeePerGas: 1000000000n, maxPriorityFeePerGas: 260000000n, type: 2 });
    const context = { ...base, id: randomUUID(), operation: 'sign', accountIndex: 0, from: child.address, to, asset, amountAtomic: '100', unsigned: tx.unsignedSerialized, unsignedHash: tx.unsignedHash, maxFeeAtomic: '70000000000000' };
    const signed = await execute(context);
    assert.equal(assertSignedIntent(signed.signedTransaction, context).from.toLowerCase(), child.address);
    assert.deepEqual(await execute(context), signed);
    await assert.rejects(execute({ ...context, amountAtomic: '101' }));
    assert.throws(() => assertSignedIntent(signed.signedTransaction, { ...context, chainId: '1' }));
  }
  const cancelled = { ...base, id: randomUUID(), operation: 'derive', accountIndex: 1 };
  await assert.rejects(signer.lookup(cancelled, true));
  now = base.expiresAt + 120001;
  assert.equal((await signer.lookup(cancelled, true)).status, 'cancelled');
  await assert.rejects(execute(cancelled));
});

test('approval continues automatically, saves signed bytes before broadcast and releases nonce only with final receipt', async t => {
  const db = await database('business'), privateDb = await database('authority');
  t.after(async () => { await db.close(); await privateDb.close(); });
  await db.query('INSERT INTO evm_instance(network_id,chain_id,genesis_hash) VALUES($1,$2,$3)', [networkId, chainId, genesis]);
  await privateDb.query('INSERT INTO evm_authority_instance(network_id,chain_id) VALUES($1,$2)', [networkId, chainId]);
  const wallet = Wallet.createRandom(), to = Wallet.createRandom().address.toLowerCase(), rootId = randomUUID(), accountId = randomUUID();
  const native = assetId(networkId);
  await db.query("INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,enabled) VALUES($1,$2,'native','POL',18,true)", [networkId,native]);
  await db.query("INSERT INTO evm_roots(network_id,tenant_id,id,label,status) VALUES($1,'1',$2,'Test','active')", [networkId,rootId]);
  await db.query("INSERT INTO evm_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,'1',$2,$3,0,$4)", [networkId,accountId,rootId,wallet.address.toLowerCase()]);
  await db.query("INSERT INTO evm_policies(network_id,tenant_id,asset_id,enabled,frozen,max_amount,daily_limit,max_fee) VALUES($1,'1',$2,true,false,1000000000000000000,3000000000000000000,1000000000000000)", [networkId,native]);
  await db.query("INSERT INTO evm_destinations(network_id,tenant_id,address,label,status,created_by,approved_by) VALUES($1,'1',$2,'Test','active','admin1','admin2')", [networkId,to]);
  let receipt = null, broadcasts = 0;
  const rpc = { verifyNetworkIdentity: async () => true, estimate: async ({ asset, amountAtomic }) => {
    const tx = Transaction.from({ to, value: BigInt(amountAtomic), chainId: 137n, nonce: 0, gasLimit: 21000n, maxFeePerGas: 1000000000n, maxPriorityFeePerGas: 260000000n, type: 2 });
    return { unsigned: tx.unsignedSerialized, unsignedHash: tx.unsignedHash, nonce: 0, maxFeeAtomic: '21000000000000' };
  }, receipt: async () => receipt, finalizedHeight: async () => 100n,
  call: async () => ({ hash: genesis }), broadcast: async raw => {
    broadcasts++;
    const row = (await db.query('SELECT signed_tx FROM evm_withdrawals')).rows[0];
    assert.equal(row.signed_tx, raw, 'signed bytes must commit before broadcast');
    throw Error('network timeout after acceptance');
  } };
  const keys = generateKeyPairSync('ed25519'), authority = createEvmAuthority({ db: privateDb, networkId, privateKey: keys.privateKey, rpc });
  const results = new Map(), signer = { lookup: async ctx => results.has(ctx.id) ? { status:'completed',result:results.get(ctx.id) } : { status:'not_found' }, execute: async (ctx, cap) => {
    verifyCapability(keys.publicKey, cap, ctx);
    const tx = Transaction.from(ctx.unsigned), raw = await wallet.signTransaction(tx.toJSON());
    const result = { signedTransaction: raw, hash: Transaction.from(raw).hash }; results.set(ctx.id,result); return result;
  } };
  const engine = createEvmEngine({ db, networkId, rpc, executionEnabled: true }), worker = createEvmWorker({ db, engine, signer, authority, authorize:async()=>true });
  for(const kind of ['api','worker','reviewer'])await db.query(`CREATE ROLE evm_polygon_mainnet_${kind}`);
  await db.query('CREATE DATABASE blackchin_evm_polygon_mainnet');
  await db.exec(grants(networkId,'business'));
  await db.query('SET ROLE evm_polygon_mainnet_api');
  const input = { accountId, assetId:native, to, amount:'0.001' };
  const pending = await engine.submit('1','test-001',input);
  assert.equal((await engine.submit('1','test-001',input)).replayed,true);
  await assert.rejects(engine.submit('1','test-001',{ ...input,amount:'0.002' }));
  await assert.rejects(engine.submit('2','test-001',input));
  await db.query('RESET ROLE');await db.query('SET ROLE evm_polygon_mainnet_worker');
  await worker.withdrawals(); assert.equal(broadcasts,0);
  const queued = (await authority.list()).items[0];
  await authority.review({ id:queued.id,tenantId:'1',action:'approve',reviewer:'admin2',expiresAt:new Date(Date.now()+300000).toISOString() });
  const revokedWorker=createEvmWorker({db,engine,signer,authority,authorize:async()=>false});
  await assert.rejects(revokedWorker.withdrawals(),error=>error.code==='REQUESTER_AUTHORIZATION_REVOKED');
  assert.equal(broadcasts,0);assert.equal(results.size,0);
  await worker.withdrawals(); assert.equal(broadcasts,1);
  assert.equal((await engine.withdrawal('1','test-001')).status,'under_review');
  assert.equal((await db.query('SELECT released_at FROM evm_nonce_reservations')).rows[0].released_at,null);
  const row = (await db.query('SELECT * FROM evm_withdrawals')).rows[0];
  receipt = { transactionHash:row.tx_hash,blockNumber:'0x10',blockHash:genesis,status:'0x1',gasUsed:'0x5208',effectiveGasPrice:'0x3b9aca00' };
  await worker.withdrawals();
  assert.equal((await engine.withdrawal('1','test-001')).status,'completed');
  assert.ok((await db.query('SELECT released_at FROM evm_nonce_reservations')).rows[0].released_at);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM evm_outbox WHERE event_type='withdrawal.completed'")).rows[0].count,1);
  await worker.withdrawals(); assert.equal(broadcasts,1);
});
