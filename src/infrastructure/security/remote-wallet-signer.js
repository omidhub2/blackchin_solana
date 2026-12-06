import { createHash } from 'node:crypto';

export function createRemoteWalletSigner({ signer, authorize }) {
  if (typeof signer?.signMessage !== 'function' || typeof authorize !== 'function') {
    throw new TypeError('Remote signer and independent authorization provider are required');
  }
  return Object.freeze({
    forWallet({ tenantId, hdWalletId, accountIndex, publicKey, network, toPublicKey, amountLamports, intentId, approvalReference, onPrepared }) {
      return async (message) => {
        const context = {
          operation: 'sign', approvalReference,
          tenantId: String(tenantId), hdWalletId: String(hdWalletId), accountIndex,
          publicKey, network, toPublicKey, lamports: Number(amountLamports), intentId,
          message: message.toString('base64'),
          messageSha256: createHash('sha256').update(message).digest('hex')
        };
        if (!Number.isSafeInteger(context.lamports) || context.lamports <= 0) {
          throw new TypeError('Transfer amount must be a safe positive lamport integer');
        }
        if (onPrepared) await onPrepared(context);
        const authorization = await authorize(context);
        return signer.signMessage({ ...context, authorization: JSON.stringify(authorization) });
      };
    }
  });
}
