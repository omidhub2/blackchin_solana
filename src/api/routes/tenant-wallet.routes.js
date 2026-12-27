import { withdrawalProgress } from '../../core/withdrawals/withdrawal-progress.js';
import { registerTenantNetworkRoutes } from './network-foundation.routes.js';
import { registerTenantEvmRoutes } from './evm.routes.js';
import { assertLegacyNetworkSelection } from '../../core/networks/catalog.js';
/**
 * Tenant-scoped Solana HD wallet API.
 *
 * This plugin authenticates every request with a tenant credential and passes
 * only the authenticated tenant id to tenant-isolated service methods.
 */
import { createTenantAuthHook, requireTenantScope } from '../middleware/tenant-auth.js';
import { getServices } from '../services-context.js';
import {
  optionalString, parsePositiveId, rejectUnknownKeys, requireBoolean,
  requireObject, requireSafeInteger, requireString, requirePublicKey,
  requireSolAmount, requireIdempotencyKey, parseListLimit, parseListOffset
} from '../validation.js';
import { badRequest } from '../../core/errors.js';
import { rateLimitHook } from '../middleware/rate-limit.js';
import { MAX_BATCH_SIZE } from '../../core/wallets/child-wallet.service.js';
import { recordOperationalEventSafe } from '../../infrastructure/database/operational-event.repository.js';
import { hashTenantWithdrawalRequest, solToLamports } from '../../core/withdrawals/tenant-withdrawal-policy.service.js';

const CREATE_FIELDS = ['label', 'ownerId'];
const STATUS_VALUES = ['active', 'disabled', 'archived'];

export async function tenantWalletRoutes(app) {
  const db = app.services?.deps?.db ?? null;
  const tenantAuth = db && typeof db.query === 'function'
    ? createTenantAuthHook({
        db,
        tenantPool: app.tenantPool,
        contextSigner: app.tenantContextSigner,
        createTenantServices: app.createTenantServices
      })
    : async (_request, reply) => reply.code(503).send({
        error: 'TENANT_API_UNAVAILABLE',
        message: 'Tenant authentication is not configured'
      });

  const distributed = db ? { db } : null;
  // Throttle unauthenticated tenant traffic before it reaches the control-plane
  // credential lookup/update. Route-specific limits below apply after identity
  // and scopes have been established.
  const tenantAuthLimiter = rateLimitHook({
    limit: 600,
    windowMs: 60_000,
    keyPrefix: 'tenant-auth-preflight',
    distributed,
    failClosed: true
  });
  app.addHook('preHandler', tenantAuthLimiter);
  app.addHook('preHandler', tenantAuth);
  const createLimiter = rateLimitHook({ limit: 10, windowMs: 60_000, keyPrefix: 'tenant-hd-create', distributed });
  const accountLimiter = rateLimitHook({ limit: 20, windowMs: 60_000, keyPrefix: 'tenant-address-create', distributed });
  const hotWalletManageLimiter = rateLimitHook({ limit: 10, windowMs: 60_000, keyPrefix: 'tenant-hot-wallet-manage', distributed });
  const recoveryLimiter = rateLimitHook({ limit: 5, windowMs: 60_000, keyPrefix: 'tenant-recovery', distributed });
  const withdrawalEstimateLimiter = rateLimitHook({ limit: 30, windowMs: 60_000, keyPrefix: 'tenant-withdrawal-estimate', distributed });
  const withdrawalSubmitLimiter = rateLimitHook({ limit: 10, windowMs: 60_000, keyPrefix: 'tenant-withdrawal-submit', distributed });
  const withdrawalApprovalLimiter = rateLimitHook({ limit: 10, windowMs: 60_000, keyPrefix: 'tenant-withdrawal-approval', distributed });
  const webhookManageLimiter = rateLimitHook({ limit: 10, windowMs: 60_000, keyPrefix: 'tenant-webhook-manage', distributed });
  const appServices = (request) => getServices(app, request);
  const services = (request) => appServices(request).tenantWallets;
  const tenantId = (request) => request.tenant.id;

  app.addHook('preHandler', async request => {
    // Explicit new network selections may not fall through to legacy Solana.
    for (const id of [request.query?.networkId, request.body?.networkId, request.headers['x-network-id']]) {
      if (id !== undefined) {
        if(request.params?.networkId && request.routeOptions.url.includes('/networks/:networkId/')) {
          if(id!==request.params.networkId)throw badRequest('Network selection must match the explicit route','NETWORK_SELECTION_MISMATCH');
        }else assertLegacyNetworkSelection(id, appServices(request).deps.network);
      }
    }
  });

  registerTenantNetworkRoutes(app, { scope: requireTenantScope('wallets:read'), services: appServices });
  registerTenantEvmRoutes(app,{scope:requireTenantScope,limiter:withdrawalSubmitLimiter});

  app.get('/identity',{preHandler:requireTenantScope('wallets:read')},async request=>({
    tenantId:String(request.tenant.id),code:request.tenant.code,purpose:request.tenant.purpose,
    network:appServices(request).deps.network,
    remoteCustody:Boolean(appServices(request).deps.remoteWalletCustody)
  }));

  // Public metadata only. Walwel uses a stable owner operation ID to recover
  // a root-create response without issuing a second non-idempotent create.
  app.get('/hd-wallets', {preHandler:requireTenantScope('wallets:read')},async request=>{
    const owner=requireString(request.query.ownerId,'ownerId',{min:1,max:64,pattern:/^[A-Za-z0-9._:-]+$/});
    const result=await appServices(request).deps.db.query(`SELECT id,label,owner_id,network,status,next_account_index
      FROM hd_wallets WHERE tenant_id=$1 AND owner_id=$2 ORDER BY id LIMIT 20`,[tenantId(request),owner]);
    return {items:result.rows.map(row=>({id:String(row.id),label:row.label,ownerId:row.owner_id,network:row.network,status:row.status,nextAccountIndex:Number(row.next_account_index)}))};
  });
  app.get('/wallets/:publicKey/activity', {preHandler:requireTenantScope('transactions:read')},async request=>{
    const address=requirePublicKey(request.params.publicKey,'publicKey');
    const result=await appServices(request).deps.db.query(`SELECT signature,direction,amount_lamports,fee_lamports,
      counterparty,network,status,commitment,block_time,created_at FROM blockchain_transactions
      WHERE tenant_id=$1 AND wallet_public_key=$2 ORDER BY created_at DESC LIMIT $3`,
      [tenantId(request),address,parseListLimit(request.query.limit,30,100)]);
    return {items:result.rows.map(row=>({...row,amountLamports:String(row.amount_lamports),feeLamports:row.fee_lamports===null?null:String(row.fee_lamports),blockTime:row.block_time,createdAt:row.created_at}))};
  });

  app.post('/hd-wallets', {
    preHandler: [requireTenantScope('wallets:write'), createLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, CREATE_FIELDS);
    const label = optionalString(body.label, 'label', { max: 100 });
    const ownerId = optionalString(body.ownerId, 'ownerId', {
      max: 64,
      pattern: /^[A-Za-z0-9._:-]+$/,
      patternMessage: 'ownerId must contain only letters, digits, dot, underscore, colon or dash'
    });
    const result = await services(request).createHdWallet({ tenantId: tenantId(request), label, ownerId });
    reply.header('Cache-Control', 'no-store');
    return reply.code(201).send(result);
  });

  app.post('/hd-wallets/:id/provision', {
    preHandler: [requireTenantScope('wallets:write'), createLimiter]
  }, async (request, reply) => {
    const id = parsePositiveId(request.params.id, 'id');
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['recoverExisting']);
    if (body.recoverExisting !== undefined) requireBoolean(body.recoverExisting, 'recoverExisting');
    const result = await services(request).provisionHdWallet({ tenantId: tenantId(request), hdWalletId: id, recoverExisting: body.recoverExisting === true });
    reply.header('Cache-Control', 'no-store');
    return result;
  });

  app.get('/hd-wallets/:id', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => {
    const id = parsePositiveId(request.params.id, 'id');
    return services(request).getHdWallet(tenantId(request), id);
  });

  app.get('/hd-wallets/:id/balance', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => {
    const id = parsePositiveId(request.params.id, 'id');
    return appServices(request).balances.getHdWalletBalance(id);
  });

  app.patch('/hd-wallets/:id', {
    preHandler: requireTenantScope('wallets:write')
  }, async (request) => {
    const id = parsePositiveId(request.params.id, 'id');
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['status', 'approvalReference']);
    const status = requireString(body.status, 'status', { max: 16 });
    if (!STATUS_VALUES.includes(status)) throw badRequest('status must be active, disabled or archived');
    return services(request).updateStatus(tenantId(request), id, status, { approvalReference: body.approvalReference });
  });

  app.post('/hd-wallets/:id/recovery-phrase/consume', {
    preHandler: [requireTenantScope('wallets:write'), recoveryLimiter]
  }, async (request, reply) => {
    const id = parsePositiveId(request.params.id, 'id');
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['token', 'confirm']);
    const result = await services(request).consumeRecoveryPhrase({
      tenantId: tenantId(request),
      hdWalletId: id,
      token: requireString(body.token, 'token', { min: 32, max: 2048 }),
      confirm: requireBoolean(body.confirm, 'confirm')
    });
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    return result;
  });

  app.get('/hd-wallets/:id/accounts', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => {
    const id = parsePositiveId(request.params.id, 'id');
    const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
    const offset = request.query.offset === undefined ? undefined : Number(request.query.offset);
    return services(request).listAccounts(tenantId(request), id, {
      limit: limit ?? undefined,
      offset: offset ?? undefined
    });
  });

  app.post('/hd-wallets/:id/accounts', {
    preHandler: [requireTenantScope('addresses:write'), accountLimiter]
  }, async (request, reply) => {
    const id = parsePositiveId(request.params.id, 'id');
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['count']);
    const count = body.count === undefined ? 1 :
      requireSafeInteger(body.count, 'count', { min: 1, max: MAX_BATCH_SIZE });
    const result = await services(request).createAccounts(tenantId(request), id, { count });
    return reply.code(201).send(result);
  });

  app.get('/hd-wallets/:id/accounts/:accountIndex', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => {
    const id = parsePositiveId(request.params.id, 'id');
    const parsed = /^\d{1,10}$/.test(request.params.accountIndex)
      ? Number(request.params.accountIndex) : NaN;
    const index = requireSafeInteger(parsed, 'accountIndex', { min: 0, max: 2_147_483_647 });
    return services(request).getAccountAtIndex(tenantId(request), id, index);
  });
  app.get('/wallets/:publicKey/usdt-balance', {
    preHandler: requireTenantScope('wallets:read')
  }, async request => {
    const publicKey = requirePublicKey(request.params.publicKey, 'publicKey');
    return appServices(request).balances.getUsdtBalance(publicKey);
  });

  app.get('/wallets/:publicKey/balance', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => {
    const publicKey = requirePublicKey(request.params.publicKey, 'publicKey');
    return appServices(request).balances.getWalletBalance(publicKey);
  });

  app.get('/hot-wallets', {
    preHandler: requireTenantScope('wallets:read')
  }, async (request) => appServices(request).hotWallets.list(tenantId(request), {
    limit: parseListLimit(request.query.limit, 20, 100),
    offset: parseListOffset(request.query.offset)
  }));

  app.post('/hot-wallets', {
    preHandler: [requireTenantScope('hot-wallets:manage'), hotWalletManageLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['publicKey', 'label', 'maxSingleLamports']);
    const wallet = await appServices(request).hotWallets.register({
      tenantId: tenantId(request),
      publicKey: requirePublicKey(body.publicKey, 'publicKey'),
      label: optionalString(body.label, 'label', { max: 100 }),
      maxSingleLamports: body.maxSingleLamports === undefined
        ? '0'
        : requireString(String(body.maxSingleLamports), 'maxSingleLamports', { max: 30, pattern: /^\d+$/ }),
      createdBy: `tenant_credential:${request.tenant.credentialId}`
    });
    await recordOperationalEventSafe(appServices(request).deps.db, {
      eventType: 'hot_wallet.registered', tenantId: tenantId(request), network: wallet.network,
      walletPublicKey: wallet.publicKey, hdWalletId: wallet.hdWalletId,
      payload: { hotWalletId: wallet.id, label: wallet.label }
    });
    return reply.code(201).send({ wallet });
  });

  app.post('/hot-wallets/:publicKey/freeze', {
    preHandler: [requireTenantScope('hot-wallets:manage'), hotWalletManageLimiter]
  }, async (request) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['reason']);
    const publicKey = requirePublicKey(request.params.publicKey, 'publicKey');
    const wallet = await appServices(request).hotWallets.freeze(tenantId(request), publicKey,
      requireString(body.reason, 'reason', { min: 1, max: 500 }));
    await recordOperationalEventSafe(appServices(request).deps.db, {
      eventType: 'hot_wallet.frozen', tenantId: tenantId(request), network: wallet.network,
      walletPublicKey: wallet.publicKey, hdWalletId: wallet.hdWalletId,
      payload: { reason: wallet.freezeReason }
    });
    return { wallet };
  });

  app.post('/hot-wallets/:publicKey/unfreeze', {
    preHandler: [requireTenantScope('hot-wallets:manage'), hotWalletManageLimiter]
  }, async (request) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, []);
    const publicKey = requirePublicKey(request.params.publicKey, 'publicKey');
    const wallet = await appServices(request).hotWallets.unfreeze(tenantId(request), publicKey);
    await recordOperationalEventSafe(appServices(request).deps.db, {
      eventType: 'hot_wallet.unfrozen', tenantId: tenantId(request), network: wallet.network,
      walletPublicKey: wallet.publicKey, hdWalletId: wallet.hdWalletId, payload: {}
    });
    return { wallet };
  });

  app.get('/webhooks', {
    preHandler: requireTenantScope('webhooks:read')
  }, async (request) => {
    const limit = parseListLimit(request.query.limit, 20, 100);
    const offset = parseListOffset(request.query.offset);
    const items = await appServices(request).webhookEndpoints.list(tenantId(request), { limit, offset });
    return { items, limit, offset };
  });

  app.post('/webhooks', {
    preHandler: [requireTenantScope('webhooks:write'), webhookManageLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['endpointUrl', 'eventTypes']);
    const result = await appServices(request).webhookEndpoints.create({
      tenantId: tenantId(request),
      endpointUrl: requireString(body.endpointUrl, 'endpointUrl', { min: 8, max: 2048 }),
      eventTypes: body.eventTypes
    });
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    return reply.code(201).send(result);
  });

  app.post('/webhooks/:id/rotate', {
    preHandler: [requireTenantScope('webhooks:write'), webhookManageLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, []);
    const result = await appServices(request).webhookEndpoints.rotateSecret({
      tenantId: tenantId(request),
      id: parsePositiveId(request.params.id, 'id')
    });
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    return result;
  });

  app.patch('/webhooks/:id', {
    preHandler: [requireTenantScope('webhooks:write'), webhookManageLimiter]
  }, async (request) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['status']);
    return {
      endpoint: await appServices(request).webhookEndpoints.setStatus({
        tenantId: tenantId(request),
        id: parsePositiveId(request.params.id, 'id'),
        status: requireString(body.status, 'status', { max: 16 })
      })
    };
  });

  app.patch('/accounts/:publicKey/status', {
    preHandler: requireTenantScope('wallets:write')
  }, async (request) => {
    const publicKey = requirePublicKey(request.params.publicKey, 'publicKey');
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['status', 'approvalReference']);
    const status = requireString(body.status, 'status', { max: 16 });
    if (!STATUS_VALUES.includes(status)) throw badRequest('status must be active, disabled or archived');
    return services(request).setAccountStatus(tenantId(request), publicKey, status, { approvalReference: body.approvalReference });
  });

  app.post('/withdrawal-approvals', {
    preHandler: [requireTenantScope('withdrawals:approve'), requireTenantScope('withdrawals:submit'), withdrawalApprovalLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, [
      'fromPublicKey', 'toPublicKey', 'amountSol', 'approvalReference',
      'expiresInSeconds'
    ]);
    const fromPublicKey = requirePublicKey(body.fromPublicKey, 'fromPublicKey');
    const toPublicKey = requirePublicKey(body.toPublicKey, 'toPublicKey');
    const amountSol = requireSolAmount(body.amountSol);
    const amountLamports = solToLamports(amountSol);
    const approvalReference = requireString(body.approvalReference, 'approvalReference', {
      min: 8, max: 128, pattern: /^[A-Za-z0-9._:-]+$/
    });
    const expiresInSeconds = requireSafeInteger(Number(body.expiresInSeconds ?? 900), 'expiresInSeconds', {
      min: 60, max: 900
    });
    const network = appServices(request).deps.network;
    const credentialId = request.tenant.credentialId;
    const approval = await appServices(request).tenantWithdrawalPolicy.issueApproval({
      tenantId: tenantId(request),
      credentialId,
      approvalReference,
      requestHash: hashTenantWithdrawalRequest({
        fromPublicKey, toPublicKey, amountLamports, network, approvalReference
      }),
      walletPublicKey: fromPublicKey,
      destinationPublicKey: toPublicKey,
      amountLamports,
      network,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      issuer: `tenant_credential:${credentialId}`,
      issuerEventId: requireIdempotencyKey(request.headers['idempotency-key']),
      requireApprovalScope: true
    });
    if (!approval.replayed) {
      await recordOperationalEventSafe(appServices(request).deps.db, {
        eventType: 'tenant_withdrawal.approval_issued',
        tenantId: approval.tenantId,
        network: approval.network,
        walletPublicKey: approval.walletPublicKey,
        payload: {
          credentialId: approval.credentialId,
          approvalReference: approval.approvalReference,
          destinationPublicKey: approval.destinationPublicKey,
          amountLamports: approval.amountLamports,
          expiresAt: approval.expiresAt
        }
      });
    }
    reply.header('Cache-Control', 'no-store');
    return reply.code(approval.replayed ? 200 : 201).send({ approval });
  });

  app.get('/withdrawals', {
    preHandler: requireTenantScope('withdrawals:read')
  }, async (request) => appServices(request).tenantWithdrawals.list({
    tenantId: tenantId(request),
    limit: parseListLimit(request.query.limit, 20, 100),
    offset: parseListOffset(request.query.offset)
  }));

  app.get('/withdrawals/:idempotencyKey', {
    preHandler: requireTenantScope('withdrawals:read')
  }, async (request) => appServices(request).tenantWithdrawals.get({
    tenantId: tenantId(request),
    idempotencyKey: requireString(request.params.idempotencyKey, 'idempotencyKey', {
      min: 16, max: 128, pattern: /^[A-Za-z0-9._:-]+$/
    })
  }));

  app.get('/transactions', {
    preHandler: requireTenantScope('transactions:read')
  }, async (request) => appServices(request).transactions.listForTenant(tenantId(request), {
    limit: parseListLimit(request.query.limit, 20, 100),
    offset: parseListOffset(request.query.offset),
    direction: request.query.direction
  }));

  app.post('/withdrawals/estimate', {
    preHandler: [requireTenantScope('withdrawals:estimate'), withdrawalEstimateLimiter]
  }, async (request) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['fromPublicKey', 'toPublicKey', 'amountSol']);
    return appServices(request).tenantWithdrawals.estimate({
      tenantId: tenantId(request),
      fromPublicKey: requirePublicKey(body.fromPublicKey, 'fromPublicKey'),
      toPublicKey: requirePublicKey(body.toPublicKey, 'toPublicKey'),
      amountSol: requireSolAmount(body.amountSol)
    });
  });

  app.post('/withdrawals', {
    preHandler: [requireTenantScope('withdrawals:submit'), withdrawalSubmitLimiter]
  }, async (request, reply) => {
    const body = requireObject(request.body ?? {}, 'body');
    rejectUnknownKeys(body, ['fromPublicKey', 'toPublicKey', 'amountSol', 'approvalReference']);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    let result;
    try { result = await appServices(request).tenantWithdrawals.submit({
      tenantId: tenantId(request),
      credentialId: request.tenant.credentialId,
      idempotencyKey: requireIdempotencyKey(request.headers['idempotency-key']),
      fromPublicKey: requirePublicKey(body.fromPublicKey, 'fromPublicKey'),
      toPublicKey: requirePublicKey(body.toPublicKey, 'toPublicKey'),
      amountSol: requireSolAmount(body.amountSol),
      approvalReference: requireString(body.approvalReference, 'approvalReference', { min: 8, max: 128, pattern: /^[A-Za-z0-9._:-]+$/ })
    }); } catch (error) {
      if (error.code !== 'WITHDRAWAL_RECONCILIATION_REQUIRED' || !appServices(request).deps.serverManagedWithdrawals) throw error;
      // An ambiguous network result is accepted server-owned work, never a
      // suggestion to send another payment. This lookup performs no retry.
      result = await appServices(request).tenantWithdrawals.get({ tenantId: tenantId(request), idempotencyKey });
      result.serverManaged = true;
    }
    result = withdrawalProgress(result, idempotencyKey);
    return reply.code(!result.terminal ? 202 : result.replayed ? 200 : 201).send(result);
  });

  app.get('/monitoring/deposits', {
    preHandler: requireTenantScope('deposits:read')
  }, async (request) => appServices(request).deposits.getMonitoringForTenant(tenantId(request)));
  app.get('/deposits', {
    preHandler: requireTenantScope('deposits:read')
  }, async (request) => {
    const limit = request.query.limit === undefined ? 20 :
      requireSafeInteger(Number(request.query.limit), 'limit', { min: 1, max: 100 });
    const offset = request.query.offset === undefined ? 0 :
      requireSafeInteger(Number(request.query.offset), 'offset', { min: 0, max: 1_000_000 });
    return appServices(request).deposits.listForTenant(tenantId(request), { limit, offset });
  });

  app.get('/deposits/:signature', {
    preHandler: requireTenantScope('deposits:read')
  }, async (request) => {
    const signature = requireString(request.params.signature, 'signature', { min: 80, max: 90, pattern: /^[1-9A-HJ-NP-Za-km-z]{80,90}$/ });
    return appServices(request).deposits.getForTenant(tenantId(request), signature);
  });
}
