import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';
import { createTenantWithdrawalPolicyService, hashTenantWithdrawalRequest } from '../src/core/withdrawals/tenant-withdrawal-policy.service.js';

// Dedicated migrated test database only. All fixtures are rolled back.
const url = process.env.TEST_WITHDRAWAL_GUARD_DATABASE_URL;
test('credential guard binds signed identity and rejects revoked, expired and unscoped keys', {
  skip: !url && 'requires a dedicated migrated TEST_WITHDRAWAL_GUARD_DATABASE_URL'
}, async () => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    const key = crypto.randomBytes(32).toString('hex');
    await client.query(`INSERT INTO private.tenant_context_secrets(singleton, secret_key)
      VALUES(TRUE, decode($1, 'hex')) ON CONFLICT(singleton)
      DO UPDATE SET secret_key = EXCLUDED.secret_key`, [key]);
    const tenant = (await client.query(`INSERT INTO tenants(tenant_code, display_name, status)
      VALUES($1, 'Guard test', 'active') RETURNING id`, ['guard_' + crypto.randomBytes(8).toString('hex')])).rows[0].id;
    const credentials = [];
    for (const scopes of [['withdrawals:submit', 'withdrawals:approve'], ['withdrawals:submit']]) {
      credentials.push((await client.query(`INSERT INTO tenant_api_credentials
        (tenant_id, key_prefix, secret_hash, scopes) VALUES($1,$2,$3,$4) RETURNING id`,
      [tenant, 'bc_live_' + crypto.randomBytes(8).toString('hex'), crypto.randomBytes(32), scopes])).rows[0].id);
    }
    const signer = createTenantContextSigner(key);
    async function guard(credential, { requestedTenant = tenant, requestedCredential = credential, signed = true, approvalScope = true } = {}) {
      await client.query('SET LOCAL ROLE blackchin_tenant_runtime');
      const context = signer.create({ tenantId: tenant, credentialId: credential });
      await client.query(`SELECT set_config('app.tenant_context',$1,true),
        set_config('app.tenant_context_signature',$2,true)`, [context.payload, signed ? context.signature : '0'.repeat(64)]);
      try {
        return (await client.query(`SELECT private.can_issue_tenant_withdrawal_approval($1,$2,$3) AS allowed`,
          [requestedTenant, requestedCredential, approvalScope])).rows[0].allowed;
      } finally {
        await client.query('RESET ROLE');
      }
    }
    assert.equal(await guard(credentials[0]), true);
    assert.equal(await guard(credentials[1]), false);
    assert.equal(await guard(credentials[0], { signed: false }), false);
    assert.equal(await guard(credentials[0], { requestedTenant: String(BigInt(tenant) + 1n) }), false);
    assert.equal(await guard(credentials[0], { requestedCredential: credentials[1] }), false);
    assert.equal(await guard(credentials[0], { approvalScope: false }), false);
    // Exercise the real service INSERT under RLS, then its idempotent replay,
    // and the dashboard branch without a signed tenant context.
    const destination = 'A5dzAtSXXEZihKXqNtZ2AoQyDVgX1icrWJeACfPeWcHj';
    const root = (await client.query(`INSERT INTO hd_wallets
      (tenant_id,network,derivation_scheme,derivation_path_template,custody_provider)
      VALUES($1,'mainnet-beta','solana-bip44','test','rust-remote') RETURNING id`, [tenant])).rows[0].id;
    const testSource = crypto.randomBytes(24).toString('hex').replaceAll('0', '1');
    // Valid base58 fixture address, unique within the copied production data.
    const walletPublicKey = testSource.replaceAll('a', 'A').slice(0, 44);
    await client.query(`INSERT INTO wallet_accounts
      (tenant_id,hd_wallet_id,public_key,account_index,derivation_path,network)
      VALUES($1,$2,$3,0,'test','mainnet-beta')`, [tenant,root,walletPublicKey]);
    await client.query(`INSERT INTO tenant_withdrawal_policies(tenant_id,enabled,emergency_frozen)
      VALUES($1,TRUE,FALSE)`, [tenant]);
    await client.query(`INSERT INTO tenant_withdrawal_destinations
      (tenant_id,network,destination_public_key,status,created_by,approved_by,approved_at)
      VALUES($1,'mainnet-beta',$2,'active','admin1','admin2',NOW())`, [tenant,destination]);
    const service = createTenantWithdrawalPolicyService({ rpc: { getBalance: async () => ({ lamports: '1000000000', network: 'mainnet-beta' }) }, db: {
      query: (...args) => client.query(...args), connect: async () => client
    } });
    async function issue(partner) {
      const reference = 'guard-test-' + (partner ? 'partner' : 'dashboard');
      const binding = { fromPublicKey: walletPublicKey, toPublicKey: destination,
        amountLamports: '100000', network: 'mainnet-beta', approvalReference: reference };
      return service.issueApproval({ tenantId: tenant, credentialId: credentials[0],
        ...binding, walletPublicKey, destinationPublicKey: destination,
        requestHash: hashTenantWithdrawalRequest(binding), expiresAt: new Date(Date.now()+120000),
        issuer: partner ? 'tenant_credential:' + credentials[0] : 'dashboard:test',
        issuerEventId: reference, requireApprovalScope: partner });
    }
    await guard(credentials[0]);
    await client.query('SET LOCAL ROLE blackchin_tenant_runtime');
    assert.equal((await issue(true)).status, 'approved');
    assert.equal((await issue(true)).replayed, true);
    await client.query('RESET ROLE');
    await client.query("SELECT set_config('app.tenant_context','',true),set_config('app.tenant_context_signature','',true)");
    assert.equal((await issue(false)).status, 'approved');
    await client.query('UPDATE tenant_api_credentials SET expires_at = NOW() - INTERVAL \'1 second\' WHERE id=$1', [credentials[0]]);
    assert.equal(await guard(credentials[0]), false);
    await client.query('UPDATE tenant_api_credentials SET expires_at=NULL, revoked_at=NOW(), status=\'revoked\' WHERE id=$1', [credentials[0]]);
    assert.equal(await guard(credentials[0]), false);
    const privileges = (await client.query(`SELECT has_table_privilege('blackchin_tenant_runtime',
      'public.tenant_api_credentials', 'SELECT') AS readable`)).rows[0];
    assert.equal(privileges.readable, false);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
