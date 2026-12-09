import { createServer } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';

export function createAuthorityServer({ socketPath, token, authorize, health = null, audit = () => {} }) {
  if (typeof token !== 'string' || token.length < 32) throw new TypeError('Authority transport token is required');
  const expected = Buffer.from(token);
  const server = createServer((socket) => {
    const chunks = [];
    let size = 0;
    let received = false;
    const timer = setTimeout(() => socket.destroy(), 10000);
    socket.on('error', () => {});
    socket.on('close', () => clearTimeout(timer));
    socket.on('data', async (chunk) => {
      if (received) return socket.destroy();
      size += chunk.length;
      if (size > 32768) return socket.destroy();
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      received = true;
      socket.pause();
      try {
        const bytes = Buffer.concat(chunks);
        if (bytes.at(-1) !== 10 || bytes.subarray(0, -1).includes(10)) throw new Error();
        const frame = JSON.parse(bytes.toString('utf8'));
        const supplied = Buffer.from(typeof frame.token === 'string' ? frame.token : '');
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error();
        if (frame.probe !== undefined) {
          if (frame.probe !== 'health-v1' || Object.keys(frame).length !== 2 || typeof health !== 'function') throw new Error();
          await health();
          audit('authority_health_checked');
          socket.end('{"ok":true,"result":{"ready":true}}\n');
          return;
        }
        const result = await authorize(frame.request);
        audit('authority_grant_committed');
        socket.end(JSON.stringify({ ok: true, result }) + '\n');
      } catch (error) {
        if (error?.code === 'AUTHORITY_APPROVAL_PENDING') {
          audit('authority_approval_pending');
          socket.end('{"ok":false,"error":"AUTHORITY_APPROVAL_PENDING"}\n');
          return;
        }
        audit('authority_request_rejected'); socket.end('{"ok":false,"error":"AUTHORIZATION_REJECTED"}\n'); }
    });
  });
  server.maxConnections = 16;
  server.on('listening', () => chmodSync(socketPath, 0o660));
  return server;
}
