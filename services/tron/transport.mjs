import Fastify from 'fastify';
import { createBridgeCodec } from './security.mjs';

export function privateClient({ networkId, key, audience, url, socketPath }) {
  if (socketPath) throw Error('Use an explicit loopback endpoint for this transport');
  const target = new URL(url);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.pathname !== '/' || target.username || target.password || target.search || target.hash) throw Error('Exact TRON loopback origin required');
  const codec = createBridgeCodec(key, audience, networkId);
  return async (path, body = {}, actor = { service: 'worker' }) => {
    let response;
    try { response = await fetch(new URL(path, target), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-TRON-Proof': codec.issue(actor, 'POST', path, body) }, body: JSON.stringify(body) }); }
    catch { throw Object.assign(Error('TRON service unavailable'), { code: 'TRON_SERVICE_UNAVAILABLE', statusCode: 503 }); }
    const result = await response.json();
    if (!response.ok) throw Object.assign(Error(result.message ?? result.error), { code: result.error, statusCode: response.status });
    return result;
  };
}
export function createPrivateServer({ db, networkId, key, audience, methods }) {
  const app = Fastify({ logger: false, bodyLimit: 65536, trustProxy: false }), codec = createBridgeCodec(key, audience, networkId);
  app.addHook('preHandler', async request => {
    request.tronActor = await codec.verify(request.headers['x-tron-proof'], request.method, request.url, request.body,
      async (nonce, expiresAt) => { await db.query('INSERT INTO tron_transport_nonces(nonce,expires_at) VALUES($1,$2)', [nonce, new Date(expiresAt)]); });
  });
  for (const [path, fn] of Object.entries(methods)) app.post(path, async request => fn(request.body, request.tronActor));
  app.setErrorHandler((error, _request, reply) => reply.code(error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 503)
    .send({ error: /^[A-Z][A-Z_]{2,80}$/.test(error.code ?? '') ? error.code : 'TRON_SERVICE_UNAVAILABLE', message: 'The TRON operation could not be completed.' }));
  app.addHook('onResponse', async () => { if (Math.random() < 0.01) await db.query('DELETE FROM tron_transport_nonces WHERE expires_at<now()').catch(() => {}); });
  return app;
}
