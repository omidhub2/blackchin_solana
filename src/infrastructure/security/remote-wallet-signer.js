import { createHash } from 'node:crypto';

// Only local control flow may assert this boundary; socket errors cannot forge it.
export class PreSignerFailure extends Error {
  constructor(cause) {
    super('Signing stopped before the Rust signer was called', { cause });
    this.code = cause?.code === 'AUTHORITY_APPROVAL_PENDING' ? 'AUTHORITY_APPROVAL_PENDING' : cause?.code === 'AUTHORITY_REJECTED' ? 'AUTHORITY_REJECTED'
      : cause?.code === 'AUTHORITY_UNAVAILABLE' ? 'AUTHORITY_UNAVAILABLE' : 'SIGNING_PREPARATION_FAILED';
  }
}

export function createRemoteWalletSigner({ signer, authorize }) {
  if (typeof signer?.signMessage !== 'function' || typeof authorize !== 'function') {
    throw new TypeError('Remote signer and independent authorization provider are required');
  }
  return Object.freeze({
    forWallet({ tenantId, hdWalletId, accountIndex, publicKey, network, toPublicKey, amountLamports, intentId, approvalReference, onPrepared, onAuthorized }) {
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
        let authorization;
        try {
          if (onPrepared) await onPrepared(context);
          authorization = await authorize(context);
          if (onAuthorized) await onAuthorized();
        } catch (cause) {
          throw new PreSignerFailure(cause);
        }
        return signer.signMessage({ ...context, authorization: JSON.stringify(authorization) });
      };
    }
  });
}
