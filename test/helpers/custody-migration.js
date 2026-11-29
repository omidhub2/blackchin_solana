import assert from 'node:assert/strict';
import pg from 'pg';
import { insertWalletAccountsForTenant } from '../../src/infrastructure/database/tenant-wallet.repository.js';

/** Synthetic HD fixture only. This is a rehearsal, not a production importer. */
export async function exerciseMigrationRehearsal({ db, socketDirectory, snapshot, converted, client, requestAuthorization, approve }) {
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name,'app_restored');
  const signerDb=new pg.Pool({host:socketDirectory,user:'postgres',database:'signer_restored'});
  const { tenantId,hdWalletId,network,children }=snapshot;
  assert.equal(hdWalletId,'12345');
  assert.equal(network,'devnet');
  const context={tenantId,hdWalletId,network,accountIndex:0};
  const rootState=async(active,reference)=>{
    const request={...context,operation:'set-root-status',active};
    await approve(reference,request);
    return client.execute(await requestAuthorization({...request,approvalReference:reference}));
  };
  try {
    await db.query(`INSERT INTO hd_wallets(id,tenant_id,network,derivation_scheme,derivation_path_template,
      mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,encryption_key_version,custody_provider,status)
      VALUES($1,$2,'devnet','solana-bip44',$3,$4,$5,$6,$7,'legacy','disabled')`,
    [hdWalletId,tenantId,"m/44'/501'/{account}'/0'",snapshot.ciphertext,snapshot.iv,snapshot.authTag,snapshot.keyVersion]);
    await insertWalletAccountsForTenant(db,tenantId,children.map(child=>({hdWalletId,publicKey:child.publicKey,
      accountIndex:child.accountIndex,derivationPath:`m/44'/501'/${child.accountIndex}'/0'`,network,scheme:'solana-bip44'})));
    const source=(await db.query('SELECT mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,custody_provider,status FROM hd_wallets WHERE id=$1',[hdWalletId])).rows[0];
    const connection=await db.connect();
    try {
      await connection.query('BEGIN');
      await connection.query("UPDATE hd_wallets SET custody_provider='rust-remote',mnemonic_encrypted=NULL,mnemonic_iv=NULL,mnemonic_auth_tag=NULL WHERE id=$1",[hdWalletId]);
      await assert.rejects(()=>connection.query('SELECT 1/0'));
      await connection.query('ROLLBACK');
    } finally { connection.release(); }
    assert.deepEqual((await db.query('SELECT mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,custody_provider,status FROM hd_wallets WHERE id=$1',[hdWalletId])).rows[0],source);
    await signerDb.query("INSERT INTO signer_roots(tenant_id,wallet_id,network,envelope,active) VALUES($1,$2,$3,$4,false)",[tenantId,hdWalletId,network,converted.envelope]);
    for(const child of children) await signerDb.query('INSERT INTO signer_children(tenant_id,wallet_id,account_index,public_key) VALUES($1,$2,$3,$4)',[tenantId,hdWalletId,child.accountIndex,child.publicKey]);
    const disabled={...context,operation:'derive'};
    await approve('migration-disabled-probe-0001',disabled);
    await assert.rejects(async()=>client.execute(await requestAuthorization({...disabled,approvalReference:'migration-disabled-probe-0001'})));
    await rootState(true,'migration-stage-activation-0001');
    for(const child of children) {
      const request={...context,operation:'derive',accountIndex:child.accountIndex};
      const reference=`migration-identity-proof-${child.accountIndex}`;
      await approve(reference,request);
      assert.equal((await client.execute(await requestAuthorization({...request,approvalReference:reference}))).publicKey,child.publicKey);
    }
    await db.query("UPDATE hd_wallets SET custody_provider='rust-remote',mnemonic_encrypted=NULL,mnemonic_iv=NULL,mnemonic_auth_tag=NULL,status='active',next_account_index=2 WHERE id=$1 AND tenant_id=$2 AND status='disabled'",[hdWalletId,tenantId]);
    assert.equal((await db.query('SELECT custody_provider FROM hd_wallets WHERE id=$1',[hdWalletId])).rows[0].custody_provider,'rust-remote');
    // Explicit rollback freezes Rust first and restores encrypted metadata in
    // disabled state. It never enables local signing or a fallback path.
    await rootState(false,'migration-freeze-rollback-0001');
    await db.query("UPDATE hd_wallets SET custody_provider='legacy',mnemonic_encrypted=$2,mnemonic_iv=$3,mnemonic_auth_tag=$4,status='disabled' WHERE id=$1",[hdWalletId,source.mnemonic_encrypted,source.mnemonic_iv,source.mnemonic_auth_tag]);
    assert.deepEqual((await db.query('SELECT mnemonic_encrypted,mnemonic_iv,mnemonic_auth_tag,custody_provider,status FROM hd_wallets WHERE id=$1',[hdWalletId])).rows[0],source);
    await approve('migration-rollback-probe-0001',disabled);
    await assert.rejects(async()=>client.execute(await requestAuthorization({...disabled,approvalReference:'migration-rollback-probe-0001'})));
    console.log(JSON.stringify({legacyRehearsal:'passed',syntheticFixture:true,identitiesPreserved:children.length,
      metadataFailureRolledBack:true,inactiveSignerRejected:true,explicitRollbackLeavesSigningDisabled:true,realWalletsMigrated:0}));
  } finally {await signerDb.end();}
}
