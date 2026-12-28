import { createConfiguredRemoteSigning } from '../infrastructure/security/configured-remote-signing.js';
import { createAutomaticExpiryService } from './withdrawals/automatic-expiry.service.js';
/**
 * Composition root: wires repositories, security primitives and services.
 *
 * `createServices(deps)` is pure with respect to the environment: production
 * uses `getDefaultDependencies()` (PostgreSQL pool, env key provider, Solana
 * RPC); tests inject fakes.
 */
import { createEnvKeyProvider, createCipher } from '../infrastructure/security/hd-envelope.js';
import { resolveDependencies } from '../infrastructure/dependencies.js';
import * as depositScannerCursors from '../infrastructure/database/deposit-scanner.repository.js';
import { createHdWalletService } from './hd-wallet/hd-wallet.service.js';
import { createChildWalletService } from './wallets/child-wallet.service.js';
import { createTenantWalletService } from './tenant-wallets/tenant-wallet.service.js';
import { createBalanceService } from './balance/hd-balance.service.js';
import { createDepositService } from './deposits/deposit.service.js';
import { createDepositReconciliationService } from './deposits/deposit-reconciliation.service.js';
import { createWithdrawalService } from './withdrawals/withdrawal.service.js';
import { createTenantWithdrawalService } from './withdrawals/tenant-withdrawal.service.js';
import { createTenantWithdrawalPolicyService } from './withdrawals/tenant-withdrawal-policy.service.js';
import { createWithdrawalReconciliationService } from './withdrawals/withdrawal-reconciliation.service.js';
import { createTransactionService } from './transactions/transaction-history.service.js';
import { standaloneWalletService } from './wallet/standalone-wallet.service.js';
import { createDashboardAuthService } from './dashboard/dashboard-auth.service.js';
import {createUnifiedDashboardAuth} from '../infrastructure/security/unified-dashboard-auth-client.js';
import { createDashboardService } from './dashboard/dashboard.service.js';
import { createHotWalletService } from './hot-wallets/hot-wallet.service.js';
import { createWebhookEndpointService } from './webhooks/webhook-endpoint.service.js';
import { createSweeperService } from './sweeper/sweeper.service.js';
import {
  createDepositScanner,
  SCANNER_MAX_BATCH_DEFAULT,
  SCANNER_PAGE_SIZE_DEFAULT
} from './deposits/deposit-scanner.service.js';
import { resolveScanWallets } from './deposits/deposit-scanner-wallets.js';
export { resolveScanWallets } from './deposits/deposit-scanner-wallets.js';

/**
 * @param {object} [overrides] Dependency overrides (tests).
 */
export function createServices(overrides = {}) {
  const base = resolveDependencies(overrides);
  const keyProvider = overrides.keyProvider ?? createEnvKeyProvider();
  const cipher = overrides.cipher ?? createCipher(keyProvider);

  const deps = {
    ...base,
    cipher,
    keyProvider,
    cursors: overrides.cursors ?? depositScannerCursors
  };

  const hdWalletService = createHdWalletService(deps);
  const childWalletService = createChildWalletService(deps);
  const hotWalletService = createHotWalletService({
    db: deps.db,
    network: deps.network,
    log: deps.log ?? (() => {})
  });
  const dashboardAuth = process.env.DASHBOARD_AUTH_MODE==='unified' ? createUnifiedDashboardAuth() : createDashboardAuthService({
    db: deps.db, cipher,
    log: deps.log ?? (() => {})
  });
  const dashboard = createDashboardService({
    db: deps.db,
    rpc: deps.rpc,
    network: deps.network,
    commitment: deps.commitment,
    webhookWorkerRef: overrides.webhookWorkerRef ?? null,
    custodyProbes: deps.custodyProbes ?? null,
    remoteSigning: Boolean(deps.remoteWalletSigner || deps.remoteWalletCustody || deps.custodyProbes),
    now: deps.now
  });
  const webhookEndpoints = createWebhookEndpointService({
    db: deps.db,
    cipher,
    log: deps.log ?? (() => {})
  });
  const sweeper = typeof deps.rpc?.estimateSolSweep === 'function' &&
    typeof deps.rpc?.sendSolWithSigner === 'function' &&
    typeof deps.rpc?.getSlot === 'function'
    ? createSweeperService({ ...deps, db: deps.sweeperDb ?? deps.db, log: deps.log ?? (() => {}) })
    : null;

  const depositService = createDepositService({ ...deps, log: deps.log ?? (() => {}) });
  const withdrawalReconciliation = createWithdrawalReconciliationService({
    remoteWalletCustody: deps.remoteWalletCustody,
    resolveExpiredSigned: deps.network === 'mainnet-beta' && deps.remoteWalletSigner
      ? createAutomaticExpiryService({ db: deps.db, endpoints: [process.env.SOLANA_RPC_URL,
          process.env.WITHDRAWAL_SECONDARY_RPC_URL || 'https://api.mainnet-beta.solana.com'] })
      : null,
    db: deps.db,
    rpc: deps.rpc,
    network: deps.network,
    batchSize: deps.withdrawalReconciliationBatchSize ?? 100,
    log: deps.log ?? (() => {})
  });

  const depositReconciliation = createDepositReconciliationService({
    db: deps.db,
    deposits: depositService,
    network: deps.network,
    batchSize: deps.reconciliationBatchSize ?? 100,
    log: deps.log ?? (() => {})
  });

  const scanner = createDepositScanner({
    db: deps.db,
    rpc: deps.rpc,
    deposits: depositService,
    cursors: deps.cursors,
    resolveWallets: (scope, network) => resolveScanWallets(deps, scope, network),
    confirmationsRequired: deps.scannerConfirmations ?? 1,
    pageSize: deps.scannerPageSize ?? SCANNER_PAGE_SIZE_DEFAULT,
    maxBatch: deps.scannerMaxBatch ?? SCANNER_MAX_BATCH_DEFAULT,
    log: deps.log ?? (() => {})
  });

  const tenantWithdrawalPolicy = createTenantWithdrawalPolicyService({
    db: deps.db,
    rpc: deps.rpc,
    log: deps.log ?? (() => {}),
    walwelCustomer: deps.walwelCustomer===true
  });

  return Object.freeze({
    deps,
    hdWallets: hdWalletService,
    childWallets: childWalletService,
    hotWallets: hotWalletService,
    sweeper,
    tenantWallets: createTenantWalletService({ ...deps, log: deps.log ?? (() => {}) }),
    tenantWithdrawalPolicy,
    tenantWithdrawals: createTenantWithdrawalService({
      ...deps,
      hotWallets: hotWalletService,
      tenantWithdrawalPolicy,
      log: deps.log ?? (() => {})
    }),
    balances: createBalanceService(deps),
    deposits: depositService,
    withdrawals: createWithdrawalService(deps),
    withdrawalReconciliation,
    transactions: createTransactionService(deps),
    standaloneWallets: standaloneWalletService,
    depositScanner: scanner,
    depositReconciliation,
    dashboard,
    dashboardAuth,
    webhookEndpoints
  });
}

/**
 * Build a request-local service graph whose database dependency is the
 * signed tenant-scoped facade. Never pass the control-plane pool here.
 */
export function createTenantRequestServices(baseServices, tenantDb, tenant = null, request = null) {
  if (!baseServices?.deps || !tenantDb ||
      typeof tenantDb.query !== 'function' || typeof tenantDb.connect !== 'function') {
    throw new TypeError('Base services and a signed tenant database are required');
  }

  return createServices({
    ...baseServices.deps,
    ...(process.env.WALLET_SIGNING_MODE==='remote' && typeof request?.headers?.['x-walwel-proof']==='string' && request.headers['x-walwel-proof'].length>0 && String(tenant?.id)===process.env.WALWEL_TENANT_ID
      ? {...createConfiguredRemoteSigning(process.env,{walwelProof:request.headers['x-walwel-proof']}),walwelCustomer:true}:{}),
    db: tenantDb,
    pool: tenantDb
  });
}
