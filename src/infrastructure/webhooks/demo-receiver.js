import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, open, stat } from 'node:fs/promises';
import path from 'node:path';
import { verifySignature, SIGNATURE_HEADER, EVENT_ID_HEADER, EVENT_TYPE_HEADER } from './webhook-signature.js';
import { assertPublishablePayload } from '../database/webhook-outbox.repository.js';

export async function createDemoReceiptStore(filename) {
  await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  let items = [];
  try {
    if ((await stat(filename)).size > 25 * 1024 * 1024) throw new Error('DEMO_STORE_FULL');
    items = (await readFile(filename, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const seen = new Set(items.map(item => item.eventId));
  let pending = Promise.resolve();
  return {
    list() { return items.slice(-50).reverse(); },
    async append(item) {
      const operation = pending.then(async () => {
        if (seen.has(item.eventId)) return false;
        try { if ((await stat(filename)).size > 25 * 1024 * 1024) throw new Error('DEMO_STORE_FULL'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        const file = await open(filename, 'a', 0o600);
        try { await file.writeFile(JSON.stringify(item) + '\n'); await file.sync(); }
        finally { await file.close(); }
        seen.add(item.eventId); items.push(item); return true;
      });
      pending = operation.catch(() => {});
      return operation;
    }
  };
}

export function createWebhookDemoReceiver({ secret, readToken, store }) {
  if (typeof secret !== 'string' || secret.length < 32 || !/^[a-f0-9]{64}$/.test(readToken ?? '')) throw new Error('Restricted demo configuration required');
  const server = http.createServer(async (request, response) => {
    const reply = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(data)); };
    if (request.url === '/receipts' && request.method === 'GET') {
      const supplied = Buffer.from(String(request.headers.authorization ?? ''));
      const expected = Buffer.from('Bearer ' + readToken);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401, { error: 'UNAUTHORIZED' });
      return reply(200, { items: store.list() });
    }
    if (request.url !== '/events' || request.method !== 'POST') return reply(404, { error: 'NOT_FOUND' });
    try {
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 65536) return reply(413, { error: 'BODY_TOO_LARGE' }); chunks.push(chunk); }
      const body = Buffer.concat(chunks).toString('utf8');
      const eventId = request.headers[EVENT_ID_HEADER], eventType = request.headers[EVENT_TYPE_HEADER];
      if (!/^[a-f0-9-]{36}$/.test(eventId ?? '') || typeof eventType !== 'string' || eventType.length > 80) return reply(400, { error: 'INVALID_EVENT' });
      if (!verifySignature({ secret, header: request.headers[SIGNATURE_HEADER], eventId, body }).valid) return reply(401, { error: 'INVALID_SIGNATURE' });
      const payload = JSON.parse(body);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return reply(400, { error: 'INVALID_PAYLOAD' });
      if (payload.eventType && payload.eventType !== eventType) return reply(400, { error: 'EVENT_TYPE_MISMATCH' });
      assertPublishablePayload(payload);
      const created = await store.append({ eventId, eventType, payload, verified: true, receivedAt: new Date().toISOString() });
      return reply(200, { accepted: true, duplicate: !created });
    } catch { return reply(503, { error: 'RECEIPT_NOT_SAVED' }); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.maxHeadersCount = 32;
  return server;
}
