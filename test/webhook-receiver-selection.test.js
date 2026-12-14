import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createWebhookEndpointService } from '../src/core/webhooks/webhook-endpoint.service.js';

test('receiver selection is tenant scoped, preserves existing secrets and rolls back on audit failure', async t => {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec(`CREATE TABLE tenant_webhook_endpoints(id bigserial PRIMARY KEY,tenant_id bigint,endpoint_url text,
    event_types text[] DEFAULT ARRAY[]::text[],status text DEFAULT 'active',secret_encrypted text,secret_iv text,
    secret_auth_tag text,encryption_key_version int,rotated_at timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),UNIQUE(tenant_id,endpoint_url));
    CREATE TABLE operational_events(id bigserial PRIMARY KEY,event_id uuid UNIQUE,tenant_id bigint,event_type text,network text,
      wallet_public_key text,hd_wallet_id bigint,payload jsonb);
    INSERT INTO tenant_webhook_endpoints(tenant_id,endpoint_url,secret_encrypted) VALUES
      (1,'https://91.239.211.189/webhooks/demo/withdrawals','original'),(2,'https://other.example/hook','other');`);
  let auditFailure = false;
  const db = { query: (sql, args) => pg.query(sql, args), async connect() { return { async query(sql, args) {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 1 };
    if (auditFailure && sql.includes('INSERT INTO operational_events')) throw new Error('Audit unavailable');
    const r = await pg.query(sql, args); return { ...r, rowCount: r.affectedRows ?? r.rows.length };
  }, release() {} }; } };
  const service = createWebhookEndpointService({ db, cipher: { currentVersion: 1,
    encrypt() { return { ciphertext: 'encrypted', iv: 'iv', authTag: 'tag' }; }, decrypt() { throw new Error('Must not reveal existing secret'); } } });
  const created = await service.selectReceiver({ tenantId: '1', endpointUrl: 'https://company.example/withdrawals' });
  assert.ok(created.secret.length >= 32);
  assert.equal((await pg.query("SELECT endpoint_url FROM tenant_webhook_endpoints WHERE tenant_id=1 AND status='active'")).rows[0].endpoint_url, created.endpoint.endpointUrl);
  assert.equal((await pg.query("SELECT status FROM tenant_webhook_endpoints WHERE tenant_id=2")).rows[0].status, 'active');
  const restored = await service.selectReceiver({ tenantId: '1', endpointUrl: 'https://91.239.211.189/webhooks/demo/withdrawals' });
  assert.equal(restored.secret, undefined);
  assert.equal((await pg.query('SELECT secret_encrypted FROM tenant_webhook_endpoints WHERE id=1')).rows[0].secret_encrypted, 'original');
  auditFailure = true;
  await assert.rejects(service.selectReceiver({ tenantId: '1', endpointUrl: 'https://third.example/hook' }), /Audit unavailable/);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM tenant_webhook_endpoints WHERE endpoint_url='https://third.example/hook'")).rows[0].n, 0);
  assert.equal((await pg.query("SELECT status FROM tenant_webhook_endpoints WHERE id=1")).rows[0].status, 'active');
  for (const endpointUrl of ['http://company.example/hook','https://127.0.0.1/hook','https://user:pass@company.example/hook']) {
    await assert.rejects(service.selectReceiver({ tenantId: '1', endpointUrl }), { code: 'INVALID_WEBHOOK_ENDPOINT' });
  }
});
