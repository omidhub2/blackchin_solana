import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { createTenantContextSigner } from '../src/infrastructure/security/tenant-context.js';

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
    const tenant = (await client.query(`INSERT INTO tenants(tenant_code, display_name)
      VALUES($1, 'Guard test') RETURNING id`, ['guard_' + crypto.randomBytes(8).toString('hex')])).rows[0].id;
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
