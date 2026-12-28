import { exerciseCustodyBrowser } from './custody-browser.js';
import { exerciseWebhookDelivery } from './webhook-flow.js';
import { createWebhookEndpointService } from '../../src/core/webhooks/webhook-endpoint.service.js';
import { createCipher } from '../../src/infrastructure/security/hd-envelope.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { buildServer } from '../../src/api/server.js';
import { createTenantContextSigner, provisionTenantContextSecret, assertTenantRuntimeRole } from '../../src/infrastructure/security/tenant-context.js';
import { issueApiCredential } from '../../src/infrastructure/database/tenant.repository.js';
import { createDashboardAuthService } from '../../src/core/dashboard/dashboard-auth.service.js';
import { createDashboardService } from '../../src/core/dashboard/dashboard.service.js';
import { createTenantWalletService } from '../../src/core/tenant-wallets/tenant-wallet.service.js';

export async function exerciseCustodyHttp({ db, socketDirectory, client, requestAuthorization, approve, keyProvider }) {
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'app_restored');
  const hmac = randomBytes(32).toString('hex');
  await provisionTenantContextSecret(db, hmac);
  await db.query('CREATE ROLE http_tenant_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT blackchin_tenant_runtime TO http_tenant_runtime');
  const tenantPool = new pg.Pool({ host: socketDirectory, user: 'http_tenant_runtime', database: 'app_restored', max: 3 });
  const previousApprover = process.env.DASHBOARD_SECOND_APPROVER_EMAIL;
  const previousKey = process.env.API_ACCESS_KEY;
  process.env.API_ACCESS_KEY = randomBytes(32).toString('hex');
  const remoteWalletCustody = { async execute(context) { return client.execute(await requestAuthorization(context)); } };
  const wallets = (database) => createTenantWalletService({ db: database, network: 'devnet', keyProvider, remoteWalletCustody,
    cipher: { encrypt() { throw new Error('HTTP remote custody must not encrypt locally'); }, decrypt() { throw new Error('HTTP remote custody must not decrypt locally'); } } });
  const auth = createDashboardAuthService({ db });
  const webhookEndpoints = createWebhookEndpointService({db,cipher:createCipher(keyProvider)});
  const services = { webhookEndpoints, deps: { db }, tenantWallets: wallets(db), dashboardAuth: auth,
    dashboard: createDashboardService({ db, network: 'devnet' }) };
  const app = buildServer({ services, logger: { level: 'silent' }, tenantPool,
    tenantContextSigner: createTenantContextSigner(hmac), createTenantServices: (database) => ({ deps: { db: database }, tenantWallets: wallets(database) }) });
  try {
    await assertTenantRuntimeRole(tenantPool);
    await db.query("INSERT INTO tenants(id,tenant_code,display_name,status) VALUES(43,'http-other-tenant','Other tenant','active')");
    const owner = await issueApiCredential(db, '42', { scopes: ['wallets:read','wallets:write','addresses:write'] });
    const reader = await issueApiCredential(db, '42', { scopes: ['wallets:read'] });
    const other = await issueApiCredential(db, '43', { scopes: ['wallets:read'] });
    const password = randomBytes(24).toString('base64url');
    for (const role of ['admin','viewer']) await auth.createUser({ email: `${role}@test.invalid`, password, displayName: role, role });
    const base = await app.listen({ host: '127.0.0.1', port: process.env.RUN_CUSTODY_BROWSER === '1' ? 3000 : 0 });
    let requests = 0;
    const call = async (path, { method='GET', headers={}, body }={}) => {
      requests++;
      const response = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      const data = await response.json();
      return { response, data, status: response.status };
    };
    const tenantHeaders = { 'x-api-key': owner.apiKey };
    const dashboard = '/api/v1/dashboard';
    const tenant = '/api/v1/tenant';
    assert.equal((await call(`${tenant}/hd-wallets/7`)).status, 401);
    assert.equal((await call(`${dashboard}/wallets`, { headers: tenantHeaders })).status, 401);
    assert.equal((await call(`${tenant}/hd-wallets`, { method:'POST', headers:{'x-api-key':reader.apiKey}, body:{} })).status,403);
    assert.equal((await call(`${dashboard}/auth/login`, { method:'POST', body:{ email:'admin@test.invalid',password:'wrong-password' } })).status,401);
    const login = async (role) => {
      const result=await call(`${dashboard}/auth/login`,{method:'POST',body:{email:`${role}@test.invalid`,password}});
      assert.equal(result.status,200);
      const cookie=result.response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
      assert.match(result.response.headers.getSetCookie()[0],/HttpOnly/);
      return { cookie, 'x-csrf-token':result.data.csrfToken };
    };
    const admin = await login('admin');
    const viewer = await login('viewer');
    assert.equal((await call(`${dashboard}/webhooks/status`,{headers:viewer})).data.status,'disabled');
    await exerciseWebhookDelivery({db,webhookEndpoints,call,admin,viewer});
    const creation = `${dashboard}/tenants/42/hd-wallets`;
    assert.equal((await call(creation,{method:'POST',headers:{cookie:admin.cookie},body:{}})).status,403);
    assert.equal((await call(creation,{method:'POST',headers:viewer,body:{}})).status,403);
    const reserved=await call(`${tenant}/hd-wallets`,{method:'POST',headers:tenantHeaders,body:{label:'HTTP remote integration'}});
    assert.equal(reserved.status,201,JSON.stringify(reserved.data));
    assert.equal(reserved.data.wallet.status,'provisioning');
    assert.equal(reserved.data.recovery,null);
    assert.equal(reserved.response.headers.get('cache-control'),'no-store');
    const id=reserved.data.wallet.id;
    assert.equal((await call(`${tenant}/hd-wallets/${id}`,{headers:{'x-api-key':other.apiKey}})).status,404);
    const context={operation:'create',tenantId:'42',hdWalletId:String(id),network:'devnet',accountIndex:0};
    await approve(reserved.data.provisioning.approvalReference,context);
    const provisionPath = `${dashboard}/tenants/42/hd-wallets/${id}/provision`;
    process.env.DASHBOARD_SECOND_APPROVER_EMAIL = 'reviewer@test.invalid';
    await auth.createUser({email:'reviewer@test.invalid',password,displayName:'reviewer',role:'admin'});
    const denied = await call(provisionPath,{method:'POST',headers:admin,body:{}});
    assert.equal(denied.status,403);
    assert.equal(denied.data.error,'SECOND_APPROVER_REQUIRED');
    const reviewer = await login('reviewer');
    const provisioned=await call(provisionPath,{method:'POST',headers:reviewer,body:{}});
    assert.equal(provisioned.status,200,JSON.stringify(provisioned.data));
    assert.equal(provisioned.data.wallet.status,'active');
    await approve(`hd-wallet-derive:42:${id}:0`,{...context,operation:'derive'});
    const children=await call(`${tenant}/hd-wallets/${id}/accounts`,{method:'POST',headers:tenantHeaders,body:{count:1}});
    assert.equal(children.status,201,JSON.stringify(children.data));
    assert.equal(children.data.accounts[0].publicKey,provisioned.data.publicKey);
    const recovery=await call(`${tenant}/hd-wallets/${id}/recovery-phrase/consume`,{method:'POST',headers:tenantHeaders,body:{confirm:true,token:'test-recovery-token-'.repeat(3)}});
    assert.equal(recovery.data.error,'REMOTE_RECOVERY_REQUIRED');
    const listing=await call(`${dashboard}/wallets`,{headers:viewer});
    assert.equal(listing.status,200);
    const serialized=JSON.stringify(listing.data);
    assert.match(serialized,/rust-remote/);
    assert.doesNotMatch(serialized,/mnemonic_encrypted|mnemonicEncrypted|privateKey|secretHash|secret_hash/);
    await db.query("UPDATE tenant_api_credentials SET status='revoked',revoked_at=now() WHERE id=$1",[owner.credential.id]);
    assert.equal((await call(`${tenant}/hd-wallets/${id}`,{headers:tenantHeaders})).status,401);
    assert.equal((await call(`${dashboard}/auth/logout`,{method:'POST',headers:admin})).status,200);
    assert.equal((await call(`${dashboard}/auth/session`,{headers:admin})).status,401);
    if(process.env.RUN_CUSTODY_BROWSER === '1') await exerciseCustodyBrowser({ db, approve, password });
    console.log(JSON.stringify({ custodyHttp:'passed',requests,realLoopbackHttp:true,restrictedTenantRole:true,
      rolesAndCsrf:true,tenantIsolation:true,remoteProvisionAndDerive:true,credentialAndSessionRevocation:true }));
  } finally {
    if(previousApprover===undefined) delete process.env.DASHBOARD_SECOND_APPROVER_EMAIL; else process.env.DASHBOARD_SECOND_APPROVER_EMAIL=previousApprover;
    await app.close(); await tenantPool.end();
    if(previousKey===undefined) delete process.env.API_ACCESS_KEY; else process.env.API_ACCESS_KEY=previousKey;
  }
}
