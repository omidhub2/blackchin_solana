import { AppError } from '../errors.js';
import { networkById } from './catalog.js';

export function defaultNetworkProfile(networkId) {
  const network = networkById(networkId);
  return { rpcSecretRef: '', fallbackRpcSecretRef: '', requiredConfirmations: null,
    startHeight: null, maxFeeAtomic: null, parameters: network.family === 'evm' ? { gasLimitCeiling: null }
      : network.family === 'bitcoin' || network.family === 'dogecoin' ? { feeRateCeiling: null }
      : network.family === 'tron' ? { energyLimit: null, bandwidthLimit: null } : {} };
}

export function validateNetworkProfile(networkId, value) {
  const defaults = defaultNetworkProfile(networkId);
  const invalid = () => { throw new AppError('Invalid network profile draft; use secret references, never credentials or RPC URLs', 400, 'INVALID_NETWORK_PROFILE'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !Object.hasOwn(defaults, key))) invalid();
  const profile = { ...defaults, ...value };
  for (const key of ['rpcSecretRef', 'fallbackRpcSecretRef']) {
    if (typeof profile[key] !== 'string' || profile[key].length > 160 ||
        (profile[key] !== '' && (!/^secret:[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(profile[key]) ||
          profile[key].slice(7).split('/').some(part => part === '.' || part === '..' || part === '')))) invalid();
  }
  if (profile.requiredConfirmations !== null && (!Number.isSafeInteger(profile.requiredConfirmations) || profile.requiredConfirmations < 1 || profile.requiredConfirmations > 100000)) invalid();
  for (const key of ['startHeight', 'maxFeeAtomic']) {
    if (profile[key] !== null && (typeof profile[key] !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(profile[key]) || BigInt(profile[key]) >= 2n ** 256n)) invalid();
  }
  if (!profile.parameters || typeof profile.parameters !== 'object' || Array.isArray(profile.parameters) ||
      Object.keys(profile.parameters).some(key => !Object.hasOwn(defaults.parameters, key))) invalid();
  profile.parameters = { ...defaults.parameters, ...profile.parameters };
  for (const value of Object.values(profile.parameters)) if (value !== null &&
      (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value))) invalid();
  return profile;
}
