import { AppError } from '../core/errors.js';
import Fastify from 'fastify';
import { requireApiKey, assertApiKeyConfigured } from './middleware/api-key-auth.js';
import { tenantWalletRoutes } from './routes/tenant-wallet.routes.js';
import { dashboardRoutes } from './routes/dashboard.routes.js';
import { trustedProxies } from './trusted-proxies.js';
import { registerEvmAuthorization } from '../infrastructure/security/evm-bridge.js';
import { registerTronAuthorization } from '../infrastructure/security/tron-bridge.js';
import { registerTonAuthorization } from '../infrastructure/security/ton-bridge.js';

const OPEN_PATHS = new Set(['/health', '/health/ready']);

/**
 * Build the Fastify application.
 *
 * @param {{
 *   services?: object,          // injected service container (tests)
 *   logger?: boolean|object,    // Fastify logger option
 * }} [options]
 */
export function buildServer({ services, logger = true, health = null, metrics = null, tenantPool = null, tenantContextSigner = null, createTenantServices = null } = {}) {
  // Fail closed before the port is opened when the API key is missing.
  assertApiKeyConfigured();
  const app = Fastify({
    logger: logger === true || logger === false
      ? {
          level: process.env.LOG_LEVEL || 'info',
          // Never let a recovery token or any credential reach the log even if
          // a handler later logs the request or its body.
          redact: {
            paths: [
              'req.headers["x-api-key"]',
              'req.headers["idempotency-key"]',
              'req.headers["x-evm-proof"]',
              'req.headers["x-ton-proof"]',
              'req.headers["x-walwel-proof"]',
              'req.body.token',
              'req.body.password',
              'req.body.totp',
              'req.headers.cookie',
              'req.body.mnemonic',
              'req.body.confirm',
              '*.token',
              '*.mnemonic',
              '*.privateKey',
              '*.secretKey',
              '*.secret'
            ],
            censor: '[REDACTED]'
          }
        }
      : logger,
    bodyLimit: 32 * 1024,
    trustProxy: trustedProxies(process.env.API_TRUSTED_PROXIES),
    // Socket-level request timeout (defends against slow clients).
    requestTimeout: 35_000
  });

  app.decorate('services', services ?? null);
  app.decorate('tenantPool', tenantPool);
  app.decorate('tenantContextSigner', tenantContextSigner);
  app.decorate('createTenantServices', createTenantServices);
  app.decorateRequest('services', null);
  app.decorateRequest('tenant', null);
  app.decorateRequest('metricsStartedAt', null);

  /**
   * Resolve the injected services once per request. Production passes them to
   * buildServer(); returning null keeps the server importable without a
   * database (health checks, tests) — endpoints then fail closed with 500.
   */
  app.addHook('onRequest', async (request) => {
    request.services = services ?? null;
    if (metrics) request.metricsStartedAt = process.hrtime.bigint();
  });

  app.addHook('onResponse', async (request, reply) => {
    if (!metrics || request.metricsStartedAt === null) return;
    const elapsedNs = process.hrtime.bigint() - request.metricsStartedAt;
    metrics.recordHttpRequest({
      method: request.method,
      route: request.routeOptions?.url ?? request.routerPath ?? 'unmatched',
      statusCode: reply.statusCode,
      durationMs: Number(elapsedNs) / 1_000_000
    });
  });

  app.addHook('preHandler', async (request, reply) => {
    if (OPEN_PATHS.has(request.url)) return;
    if (request.url.startsWith('/api/v1/tenant/')) return;
    // Dashboard routes authenticate with an operator session cookie, never a
    // partner API key. The dashboard plugin enforces its own session + CSRF.
    if (request.url.startsWith('/api/v1/dashboard/')) return;
    if (/^\/api\/v1\/internal\/evm\/[a-z-]+\/authorize$/.test(request.url)) return; // Separate network-bound HMAC authentication.
    // This exact POST authenticates its own network/audience/body-bound proof.
    if (request.method === 'POST' && request.url === '/api/v1/internal/ton/ton-mainnet/authorize') return;
    if (request.method === 'POST' && request.url === '/api/v1/internal/tron/tron-mainnet/authorize') return;
    return requireApiKey(request, reply);
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    return payload;
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'blackchin-wallet-engine'
  }));

  /**
   * Readiness: database reachability + background worker state. Coarse status
   * only; no infrastructure identifiers.
   */
  app.get('/health/ready', async (_request, reply) => {
    if (!health) {
      return reply.code(503).send({ ready: false, checks: { health: 'unconfigured' } });
    }

    const result = await health.ready();
    return reply.code(result.statusCode).send(result.body);
  });

  // Operator readiness uses the platform API key, including authenticated
  // Signer/Authority probes. Keep this route off the public reverse proxy.
  app.get('/ops/ready', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!health) return reply.code(503).send({ ready: false });
    const result = await health.ready();
    return reply.code(result.statusCode).send(result.body);
  });

  // Prometheus metrics are protected by the standard API-key hook. Never
  // expose request paths with IDs, query values or wallet identifiers.
  app.get('/metrics', async (_request, reply) => {
    if (!metrics) {
      return reply.code(503).send('metrics_unavailable\\n');
    }
    if (health) await health.ready();
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    return metrics.render();
  });

  // Customer wallet operations are tenant-scoped. Legacy global wallet,
  // HD-wallet and transfer routes are intentionally not mounted.
  app.register(tenantWalletRoutes, { prefix: '/api/v1/tenant' });
  app.register(dashboardRoutes, { prefix: '/api/v1/dashboard' });
  registerEvmAuthorization(app);
  registerTronAuthorization(app);
  registerTonAuthorization(app);

  // Fastify's own client errors (invalid JSON, oversized payload) keep their
  // 4xx status instead of being masked as an internal server error.
  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      Number.isInteger(error.statusCode) &&
        error.statusCode >= 400 &&
        error.statusCode < 600
        ? error.statusCode
        : 500;

    request.log.error({
      code: error.code,
      statusCode,
      message: error.message
    }, 'Request failed');

    // Preserve Fastify client-error codes (e.g. FST_ERR_CTP_INVALID_JSON_BODY).
    const keepErrorCode =
      statusCode < 500 && typeof error.code === 'string' && error.code.startsWith('FST_');

    return reply.code(statusCode).send({
      error: statusCode >= 500
        ? (['WITHDRAWAL_RECONCILIATION_REQUIRED', 'RECIPIENT_BALANCE_UNAVAILABLE'].includes(error.code) ? error.code : 'INTERNAL_SERVER_ERROR')
        : keepErrorCode
          ? error.code
          : (error.code ?? 'REQUEST_ERROR'),
      message: statusCode >= 500 ? 'The request could not be completed' : error.message,
      ...(statusCode === 400 && error instanceof AppError && error.code === 'RECIPIENT_INITIAL_FUNDING_REQUIRED'
        ? { details: error.details } : {})
    });
  });

  // Unknown routes return 404 instead of being reported as request failures.
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({
      error: 'NOT_FOUND',
      message: 'Route not found'
    })
  );

  return app;
}
