import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { NETWORKS } from '../src/core/networks/catalog.js';
import { readNetworkProfile, saveNetworkProfile } from '../src/infrastructure/database/network-profile.repository.js';

test('additive PostgreSQL migration preserves Solana and isolates versioned, audited network drafts', async () => {
  const pg = new PGlite();
  const query = (sql, params) => pg.query(sql, params);
  const db = { query, async connect() { return { query, release() {} }; } };
  try {
    await pg.exec(`CREATE ROLE blackchin_mainnet_control; CREATE ROLE blackchin_mainnet_tenant; CREATE ROLE blackchin_mainnet_deposit;
      CREATE TABLE hd_wallets(id integer PRIMARY KEY,network text,encrypted_root text);
      INSERT INTO hd_wallets VALUES(1,'mainnet-beta','unchanged-sentinel');`);
    const before = (await query('SELECT * FROM hd_wallets')).rows;
    const sql = await readFile(new URL('../migrations/0030_multi_core_profile_drafts.sql', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('../migrations/0031_polygon_profile_draft.sql', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('../migrations/0032_ton_profile_draft.sql', import.meta.url), 'utf8');
    await pg.exec(sql);
    assert.deepEqual((await query('SELECT * FROM hd_wallets')).rows, before);
    for (const network of NETWORKS) assert.ok(sql.includes("'" + network.id + "'"));
    await pg.exec('SET ROLE blackchin_mainnet_control');
    assert.equal((await readNetworkProfile(db, 'bsc-mainnet')).version, 0);
    let bsc = await saveNetworkProfile(db, { networkId: 'bsc-mainnet', expectedVersion: 0, profile: { rpcSecretRef: 'secret:bsc/primary' }, actorId: 'admin2' });
    assert.equal(bsc.version, 1);
    await saveNetworkProfile(db, { networkId: 'tron-mainnet', expectedVersion: 0, profile: { parameters: { energyLimit: '50000' } }, actorId: 'admin2' });
    bsc = await saveNetworkProfile(db, { networkId: 'bsc-mainnet', expectedVersion: 1, profile: { requiredConfirmations: 20 }, actorId: 'admin2' });
    assert.equal(bsc.version, 2);
    assert.equal((await readNetworkProfile(db, 'tron-mainnet')).version, 1);
    await saveNetworkProfile(db, { networkId: 'polygon-mainnet', expectedVersion: 0, profile: { requiredConfirmations: 20 }, actorId: 'admin2' });
    assert.equal((await readNetworkProfile(db, 'polygon-mainnet')).version, 1);
    await saveNetworkProfile(db, { networkId: 'ton-mainnet', expectedVersion: 0, profile: { rpcSecretRef:'secret:ton/mainnet',maxFeeAtomic:'100000000' }, actorId: 'admin2' });
    assert.equal((await readNetworkProfile(db, 'ton-mainnet')).version, 1);
    assert.equal((await readNetworkProfile(db, 'bsc-mainnet')).version, 2);
    await assert.rejects(saveNetworkProfile(db, { networkId: 'bsc-mainnet', expectedVersion: 1, profile: {}, actorId: 'stale' }), error => error.code === 'NETWORK_PROFILE_CONFLICT');
    assert.equal((await query('SELECT * FROM network_profile_audit')).rows.length, 5);
    assert.equal((await query("SELECT has_table_privilege(current_user,'network_profile_audit','UPDATE') AS allowed")).rows[0].allowed, false);
    await pg.exec('RESET ROLE');
    for (const role of ['blackchin_mainnet_tenant', 'blackchin_mainnet_deposit']) {
      assert.equal((await query("SELECT has_table_privilege($1,'network_profile_drafts','SELECT') AS allowed", [role])).rows[0].allowed, false);
    }
    await pg.exec(`CREATE FUNCTION reject_profile_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END; $$;
      CREATE TRIGGER reject_profile_audit BEFORE INSERT ON network_profile_audit FOR EACH ROW EXECUTE FUNCTION reject_profile_audit();`);
    await assert.rejects(saveNetworkProfile(db, { networkId: 'bsc-mainnet', expectedVersion: 2, profile: {}, actorId: 'admin2' }));
    assert.equal((await readNetworkProfile(db, 'bsc-mainnet')).version, 2, 'Audit and update must roll back together');
    assert.deepEqual((await query('SELECT * FROM hd_wallets')).rows, before);
  } finally { await pg.close(); }
});
