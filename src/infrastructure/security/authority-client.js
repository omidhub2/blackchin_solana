import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';

export function createAuthorityClient({ socketPath, token, timeoutMs = 12000 }) {
  if (!isAbsolute(socketPath) || typeof token !== 'string' || token.length < 32 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new TypeError('Invalid authority client configuration');
  return async (context) => {
    const { approvalReference, messageSha256, ...requestContext } = context;
    const frame = JSON.stringify({ token, request: { approvalReference, context: requestContext } }) + '\n';
    if (Buffer.byteLength(frame) > 32768) throw new Error('Authority request is too large');
    return new Promise((resolve, reject) => {
      const socket = createConnection({ path: socketPath });
      const chunks = [];
      let length = 0;
      let complete = false;
      const timer = setTimeout(fail, timeoutMs);
      function fail() { clearTimeout(timer); socket.destroy(); const error = new Error('Independent authority is unavailable'); error.code = 'AUTHORITY_UNAVAILABLE'; reject(error); }
      socket.on('error', fail);
      socket.on('connect', () => socket.write(frame));
      socket.on('data', (chunk) => {
        length += chunk.length;
        if (length > 32768) return fail();
        chunks.push(chunk);
        if (!chunk.includes(10)) return;
        try {
          const bytes = Buffer.concat(chunks);
          if (bytes.at(-1) !== 10 || bytes.subarray(0, -1).includes(10)) return fail();
          const response = JSON.parse(bytes.toString('utf8'));
          if (response.ok === false && ['AUTHORIZATION_REJECTED', 'AUTHORITY_APPROVAL_PENDING'].includes(response.error)) {
            complete = true;
            clearTimeout(timer);
            socket.destroy();
            const error = new Error('Independent authority rejected the signing request');
            error.code = response.error === 'AUTHORITY_APPROVAL_PENDING' ? 'AUTHORITY_APPROVAL_PENDING' : 'AUTHORITY_REJECTED';
            reject(error);
            return;
          }
          if (response.ok !== true || typeof response.result?.payload !== 'string' || typeof response.result?.signature !== 'string') return fail();
          complete = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(response.result);
        } catch { fail(); }
      });
      socket.on('close', () => { if (!complete) fail(); });
    });
  };
}
