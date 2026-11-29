import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';

function rejected() {
  const error = new Error('Independent signer request failed');
  error.code = 'REMOTE_SIGNER_REJECTED';
  error.statusCode = 503;
  return error;
}

export function createUnixSignerClient({ socketPath, bearerToken, timeoutMs = 5000 } = {}) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath)) throw new TypeError('An absolute Unix socket path is required');
  if (typeof bearerToken !== 'string' || bearerToken.length < 32) throw new TypeError('A signer transport token is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new TypeError('Invalid signer timeout');

  async function execute(authorization) {
    if (!authorization || typeof authorization.payload !== 'string' || typeof authorization.signature !== 'string') throw rejected();
    const encoded = Buffer.from(authorization.payload, 'base64');
    if (encoded.length > 16384 || encoded.toString('base64') !== authorization.payload) throw rejected();
    const grant = JSON.parse(encoded.toString('utf8'));
    const frame = JSON.stringify({ token: bearerToken, payload: authorization.payload, signature: authorization.signature }) + '\n';
    if (Buffer.byteLength(frame) > 32768) throw rejected();
    const result = await new Promise((resolve, reject) => {
      const socket = createConnection({ path: socketPath });
      const chunks = [];
      let size = 0;
      let complete = false;
      const timer = setTimeout(() => fail(), timeoutMs);
      function fail() { socket.destroy(); clearTimeout(timer); reject(rejected()); }
      socket.on('error', fail);
      socket.on('connect', () => socket.write(frame));
      socket.on('data', (chunk) => {
        size += chunk.length;
        if (size > 4096) return fail();
        chunks.push(chunk);
        if (!chunk.includes(10)) return;
        try {
          const bytes = Buffer.concat(chunks);
          if (bytes[bytes.length - 1] !== 10 || bytes.subarray(0, -1).includes(10)) return fail();
          const response = JSON.parse(bytes.toString('utf8'));
          if (response.ok !== true || !response.result) return fail();
          complete = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(response.result);
        } catch { fail(); }
      });
      socket.on('close', () => { if (!complete) fail(); });
    });
    if (['set-root-status', 'set-child-status'].includes(grant.operation)) {
      if (typeof result.active !== 'boolean' || result.active !== grant.active) throw rejected();
      return Object.freeze(result);
    }
    if (['sign', 'lookup-intent'].includes(grant.operation)) {
      const message = Buffer.from(grant.message, 'base64');
      const signature = Buffer.from(result.signature ?? '', 'base64');
      const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'), new PublicKey(grant.publicKey).toBuffer()
      ]) });
      if (result.publicKey !== grant.publicKey || signature.length !== 64 ||
          signature.toString('base64') !== result.signature ||
          result.messageSha256 !== createHash('sha256').update(message).digest('hex') ||
          !verify(null, message, key, signature)) throw rejected();
      return Object.freeze({ ...result, signature });
    }
    const publicKey = new PublicKey(result.publicKey);
    if (publicKey.toBase58() !== result.publicKey) throw rejected();
    return Object.freeze(result);
  }

  async function signMessage(input) {
    const authorization = JSON.parse(input.authorization);
    const grant = JSON.parse(Buffer.from(authorization.payload, 'base64').toString('utf8'));
    for (const name of ['tenantId', 'hdWalletId', 'accountIndex', 'publicKey', 'network', 'message', 'toPublicKey', 'lamports', 'intentId']) {
      if (grant[name] !== input[name]) throw rejected();
    }
    if (grant.operation !== 'sign') throw rejected();
    return execute(authorization);
  }
  return Object.freeze({ execute, signMessage });
}
