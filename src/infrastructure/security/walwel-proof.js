import { createHmac, timingSafeEqual } from 'node:crypto';
const FIELDS = ['operation', 'tenantId', 'hdWalletId', 'network', 'accountIndex', 'publicKey', 'toPublicKey', 'lamports', 'intentId'];
const identity = context => Object.fromEntries(FIELDS.filter(key => context[key] !== undefined).map(key => [key, context[key]]));
export function createWalwelProofCodec({ key, tenantId, network, now = () => Date.now() }) {
    if (!Buffer.isBuffer(key) || key.length !== 32 || !/^[1-9]\d*$/.test(tenantId) || !['devnet', 'mainnet-beta'].includes(network))
        throw new Error('Invalid isolated Walwel authorization configuration');
    const mac = payload => createHmac('sha256', key).update('walwel-authority-v1:' + payload).digest();
    return {
        tenantId, network,
        issue(context, { userId, actionId, reference }) {
            if (String(context.tenantId) !== tenantId || context.network !== network)
                throw new Error('Walwel tenant/network mismatch');
            const payload = Buffer.from(JSON.stringify({ version: 1, userId, actionId, reference, expiresAt: Math.floor(now() / 1000) + 90, context: identity(context) })).toString('base64url');
            return payload + '.' + mac(payload).toString('base64url');
        },
        verify(token, context, reference) {
            if (typeof token !== 'string' || token.length > 8192)
                return false;
            try {
                const [payload, signature, ...extra] = token.split('.');
                if (extra.length || !payload || !signature)
                    return false;
                const expected = mac(payload), actual = Buffer.from(signature, 'base64url');
                if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
                    return false;
                const proof = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
                return proof.version === 1 && typeof proof.userId === 'string' && typeof proof.actionId === 'string' &&
                    proof.reference === reference && Number.isSafeInteger(proof.expiresAt) && proof.expiresAt > Math.floor(now() / 1000) && proof.expiresAt <= Math.floor(now() / 1000) + 90 &&
                    String(context.tenantId) === tenantId && context.network === network && ['create', 'derive', 'sign'].includes(context.operation) &&
                    JSON.stringify(proof.context) === JSON.stringify(identity(context));
            }
            catch {
                return false;
            }
        }
    };
}
