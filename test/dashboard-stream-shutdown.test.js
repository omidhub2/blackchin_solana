import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Fastify from 'fastify';
import { dashboardRoutes } from '../src/api/routes/dashboard.routes.js';

test('graceful shutdown closes a live dashboard event stream without killing the API process', async t => {
  const app = Fastify();
  app.decorate('services', {
    deps: { db: { async query() { return { rows: [] }; } } },
    dashboardAuth: { async authenticate() { return { sessionId: 'fixture',
      expiresAt: new Date(Date.now() + 60000), user: { id: '1', role: 'viewer', email: 'fixture@example.com' } }; } },
    dashboard: { async overview() { return { lastEventId: 0 }; } }
  });
  await app.register(dashboardRoutes, { prefix: '/api/v1/dashboard' });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  let request, response;
  t.after(async () => { request?.destroy(); response?.destroy(); await app.close(); });
  await new Promise((resolve, reject) => {
    request = http.get({ hostname: '127.0.0.1', port: address.port, path: '/api/v1/dashboard/stream',
      headers: { cookie: 'bc_dashboard_session=fixture' } }, incoming => {
      response = incoming;
      assert.equal(incoming.statusCode, 200);
      incoming.once('data', resolve);
    });
    request.on('error', reject);
  });
  const ended = new Promise(resolve => response.once('end', resolve));
  response.resume();
  let timer;
  try {
    await Promise.race([Promise.all([app.close(), ended]), new Promise((_, reject) => {
      timer = setTimeout(() => { request.destroy(); response.destroy(); reject(new Error('SSE blocked shutdown')); }, 2000);
    })]);
  } finally { clearTimeout(timer); }
});
