import { createCustodyProbe } from './custody-probe.js';
import { createUnixSignerClient } from './unix-signer-client.js';
import { createAuthorityClient } from './authority-client.js';
import { createRemoteWalletSigner } from './remote-wallet-signer.js';

export function createConfiguredRemoteSigning(env = process.env, { walwelProof = null } = {}) {
  const mode = env.WALLET_SIGNING_MODE ?? 'legacy';
  if (!['legacy', 'remote'].includes(mode)) throw new TypeError('WALLET_SIGNING_MODE must be legacy or remote');
  if (mode === 'legacy') return {};
  const signer = createUnixSignerClient({ socketPath: env.SIGNER_SOCKET_PATH, bearerToken: env.SIGNER_TRANSPORT_TOKEN });
  const authority=createAuthorityClient({ socketPath: env.AUTHORITY_SOCKET_PATH, token: env.AUTHORITY_TRANSPORT_TOKEN });
  const authorize=context=>authority({...context,...(walwelProof?{walwelProof}:{})});
  return {
    custodyProbes: Object.freeze({
      signer: createCustodyProbe({ socketPath: env.SIGNER_SOCKET_PATH, token: env.SIGNER_TRANSPORT_TOKEN }),
      authority: createCustodyProbe({ socketPath: env.AUTHORITY_SOCKET_PATH, token: env.AUTHORITY_TRANSPORT_TOKEN })
    }),
    remoteWalletSigner: createRemoteWalletSigner({ signer, authorize }),
    remoteWalletCustody: Object.freeze({
      async execute(context) {
        return signer.execute(await authorize(context));
      }
    })
  };
}
