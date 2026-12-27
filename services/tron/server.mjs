import { fileURLToPath } from 'node:url';
import { createWalletSetupProof } from './security.mjs';
import { createPrivateServer } from './transport.mjs';
import { createNetworkPolicy } from './network-policy.mjs';
import { createUsdPrices } from './usd-prices.mjs';
import { createTronEngine } from './engine.mjs';
import { createTronWebhooks } from './webhooks.mjs';
import { loadConfig, secret, pool, rpcFor, roleFor, assertDatabase } from './config.mjs';
import { createCipher, createEnvKeyProvider } from '../../src/infrastructure/security/hd-envelope.js';

export function createTronApi({ db, networkId, key, engine, webhooks }) {
  const allowed = new Set(['health','assets','overview','roots','accounts','createRoot','derive','balance','estimate','submit','withdrawal','list','tagHot','webhooks','createWebhook','disableWebhook']);
  const scopes = { createRoot:'wallets:write',derive:'wallets:write',tagHot:'hot-wallets:manage',estimate:'withdrawals:estimate',submit:'withdrawals:submit',withdrawal:'withdrawals:read',webhooks:'webhooks:read',createWebhook:'webhooks:write',disableWebhook:'webhooks:write' };
  return createPrivateServer({ db, networkId, key, audience: 'business', methods: {
    '/execute': async ({ operation, input = {} }, actor) => {
      if (!allowed.has(operation) || !actor || !['tenant','dashboard'].includes(actor.kind)) throw Object.assign(Error(), { code:'TRON_FORBIDDEN',statusCode:403 });
      if (actor.kind === 'tenant') {
        const scope = scopes[operation] ?? (operation === 'list' ? { deposits:'deposits:read',withdrawals:'withdrawals:read',transactions:'transactions:read' }[input.resource] ?? 'wallets:read' : 'wallets:read');
        if (!actor.tenantId || !Array.isArray(actor.scopes) || !actor.scopes.includes(scope)) throw Object.assign(Error(),{code:'TRON_SCOPE_REQUIRED',statusCode:403});
      } else if (['createRoot','derive','tagHot','submit','createWebhook','disableWebhook'].includes(operation) && !['operator','admin'].includes(actor.role)) throw Object.assign(Error(),{code:'TRON_FORBIDDEN',statusCode:403});
      const tenantId = actor.kind === 'tenant' ? String(actor.tenantId) : input.tenantId == null ? null : String(input.tenantId);
      if (!['health','assets','overview','roots','accounts','list'].includes(operation) && !tenantId) throw Object.assign(Error(),{code:'TENANT_REQUIRED',statusCode:400});
      switch (operation) {
        case 'health': return engine.health();
        case 'assets': return engine.assets();
        case 'overview': return engine.overview(tenantId);
        case 'roots': return engine.roots(tenantId);
        case 'accounts': return engine.accounts(tenantId,input.rootId ?? null);
        case 'createRoot': return engine.createRoot(tenantId,input,actor);
        case 'derive': return engine.derive(tenantId,input.rootId,input.count,actor);
        case 'balance': return engine.balance(tenantId,input.accountId,input.assetId);
        case 'estimate': return engine.estimate(tenantId,input,actor);
        case 'submit': return engine.submit(tenantId,input.idempotencyKey,input,actor);
        case 'withdrawal': return engine.withdrawal(tenantId,input.idempotencyKey);
        case 'list': return engine.list(tenantId,input.resource);
        case 'tagHot': return engine.tagHot(tenantId,input.accountId,input.enabled);
        case 'webhooks': return webhooks.list(tenantId);
        case 'createWebhook': return webhooks.create(tenantId,input.url);
        case 'disableWebhook': return webhooks.disable(tenantId,input.endpointId);
      }
    }
  } });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig(), db = pool(config.database,roleFor(config.networkId,'api')), rpc = rpcFor(config);
  await assertDatabase(db,'business',config); await rpc.verifyNetworkIdentity();
  const webhooks = createTronWebhooks({ db,networkId:config.networkId,cipher:createCipher(createEnvKeyProvider({ENCRYPTION_KEY:secret(config.webhookKeyFile)})) });
  const certifySetup=config.autoTenantSetup===true?createWalletSetupProof(secret(config.setupProofKeyFile)).issue:null;
  const app = createTronApi({ db,networkId:config.networkId,key:secret(config.bridgeKeyFile),engine:createTronEngine({db,networkId:config.networkId,rpc,executionEnabled:config.executionEnabled===true,withdrawalsEnabled:config.withdrawalsEnabled!==false,autoTenantSetup:config.autoTenantSetup===true,certifySetup,networkPolicy:config.policyMode==='network-usd'?createNetworkPolicy({db,networkId:config.networkId,quotePrice:createUsdPrices({networkId:config.networkId,apiKey:config.pricingKeyFile?secret(config.pricingKeyFile):null})}):null}),webhooks });
  await app.listen({host:'127.0.0.1',port:config.port});
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{await app.close();await db.end();});
}
