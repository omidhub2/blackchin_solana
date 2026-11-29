import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';

/** Authenticated readiness only: cannot create approvals, wallets or signatures. */
export function createCustodyProbe({ socketPath, token, timeoutMs = 2000 }) {
  if (!isAbsolute(socketPath) || typeof token !== 'string' || token.length < 32 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10000) throw new TypeError('Invalid custody probe configuration');
  return () => new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let bytes = Buffer.alloc(0);
    let complete = false;
    const timer = setTimeout(fail, timeoutMs);
    function fail() { clearTimeout(timer); socket.destroy(); reject(new Error('Custody health unavailable')); }
    socket.on('error', fail);
    socket.on('connect', () => socket.write(JSON.stringify({ token, probe: 'health-v1' }) + '\n'));
    socket.on('data', (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 1024) return fail();
      if (!bytes.includes(10)) return;
      try {
        if (bytes.at(-1) !== 10 || bytes.subarray(0,-1).includes(10)) return fail();
        const result = JSON.parse(bytes.toString('utf8'));
        if (result.ok !== true || result.result?.ready !== true) return fail();
        complete = true; clearTimeout(timer); socket.destroy(); resolve(true);
      } catch { fail(); }
    });
    socket.on('close', () => { if (!complete) fail(); });
  });
}
