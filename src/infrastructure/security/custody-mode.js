import { AppError } from '../../core/errors.js';

export function assertLocalCustodyAllowed() {
  if (process.env.WALLET_SIGNING_MODE === 'remote') {
    throw new AppError('Use the tenant remote-custody operation or an explicit legacy migration', 503, 'LOCAL_KEY_CUSTODY_DISABLED');
  }
}
