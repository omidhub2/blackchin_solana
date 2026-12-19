import { createHmac, randomUUID, sign, verify, timingSafeEqual } from 'node:crypto';
import { canonical, digest, protocolError as fail } from '../../src/core/networks/canonical.js';
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Dedicated API-to-Authority proof; workers never receive this key.
export function createWalletSetupProof(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw Error('Independent wallet setup proof key required');
  const mac = context => {
    const { setupProof, ...body } = context;
    if (!['create','derive'].includes(body.operation) || body.requester?.kind !== 'tenant' || body.requester.tenantId !== body.tenantId || !body.requester.scopes?.includes('wallets:write')) throw fail('WALLET_SETUP_PROOF_REJECTED');
    return createHmac('sha256',key).update('wallet-setup-v1\0'+canonical(body)).digest('base64url');
  };
  return { issue:mac, verify(context) { if (!equal(mac(context),context.setupProof)) throw fail('WALLET_SETUP_PROOF_REJECTED'); return true; } };
}

export function issueCapability(privateKey, context, expiresAt, now = Date.now()) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 90000) throw fail('INVALID_CAPABILITY_EXPIRY');
  const body = { version: 1, networkId: context.networkId, chainId: context.chainId, tenantId: context.tenantId,
    requestId: context.id, contextHash: digest(context), expiresAt, jti: randomUUID() };
  const payload = Buffer.from(canonical(body)).toString('base64url');
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64url') };
}
export function verifyCapability(publicKey, capability, context, now = Date.now()) {
  if (typeof capability?.payload !== 'string' || capability.payload.length > 4096 || typeof capability.signature !== 'string' ||
      !verify(null, Buffer.from(capability.payload), publicKey, Buffer.from(capability.signature, 'base64url'))) throw fail('AUTHORITY_CAPABILITY_REJECTED');
  let claims; try { claims = JSON.parse(Buffer.from(capability.payload, 'base64url')); } catch { throw fail('AUTHORITY_CAPABILITY_REJECTED'); }
  if (claims.version !== 1 || claims.networkId !== context.networkId || claims.chainId !== context.chainId || claims.tenantId !== context.tenantId ||
      claims.requestId !== context.id || claims.contextHash !== digest(context) || !Number.isSafeInteger(claims.expiresAt) ||
      claims.expiresAt <= now || claims.expiresAt > now + 90000 || !/^[0-9a-f-]{36}$/.test(claims.jti)) throw fail('AUTHORITY_CAPABILITY_REJECTED');
  return claims;
}

// Core bridge, worker/Authority and Walwel use distinct keys and audiences.
export function createBridgeCodec(key, audience, networkId, now = () => Date.now()) {
  if (typeof key !== 'string' || key.length < 32) throw Error('Independent TRON bridge key required');
  const mac = payload => createHmac('sha256', key).update(payload).digest('base64url');
  return {
    issue(actor, method, path, body) {
      const payload = Buffer.from(canonical({ actor, audience, networkId, method, path,
        bodyHash: digest(body ?? null), expiresAt: now() + 30000, nonce: randomUUID() })).toString('base64url');
      return payload + '.' + mac(payload);
    },
    async verify(token, method, path, body, consume) {
      if (typeof token !== 'string' || token.length > 8192) throw fail('BRIDGE_UNAUTHORIZED', 'Unauthorized', 401);
      const [payload, signature, extra] = token.split('.');
      if (!payload || !signature || extra !== undefined || !equal(mac(payload), signature)) throw fail('BRIDGE_UNAUTHORIZED', 'Unauthorized', 401);
      let claims; try { claims = JSON.parse(Buffer.from(payload, 'base64url')); } catch { throw fail('BRIDGE_UNAUTHORIZED'); }
      if (claims.audience !== audience || claims.networkId !== networkId || claims.method !== method || claims.path !== path ||
          claims.bodyHash !== digest(body ?? null) || !Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= now() ||
          claims.expiresAt > now() + 30000 || typeof claims.nonce !== 'string' || !/^[0-9a-f-]{36}$/.test(claims.nonce)) throw fail('BRIDGE_UNAUTHORIZED', 'Unauthorized', 401);
      await consume(claims.nonce, claims.expiresAt);
      return claims.actor;
    }
  };
}
