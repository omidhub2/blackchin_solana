import { Address } from '@ton/core';
import { protocolError } from '../../src/core/networks/canonical.js';
export const fail = protocolError;
export const TON = Object.freeze({ id: 'ton-mainnet', family: 'ton', chainId: '-239', symbol: 'GRAM', decimals: 9, tokenStandard: 'Jetton', explorer: 'https://tonviewer.com' });
export function address(value) {
  if (typeof value !== 'string' || value.length > 128) throw fail('INVALID_TON_ADDRESS');
  try {
    const parsed = Address.isRaw(value) ? Address.parseRaw(value) : Address.parseFriendly(value);
    if (parsed.isTestOnly) throw fail('TON_MAINNET_ADDRESS_REQUIRED');
    const result = parsed.address ?? parsed;
    if (result.workChain !== 0 || result.hash.equals(Buffer.alloc(32))) throw fail('INVALID_TON_ADDRESS');
    return result.toRawString();
  } catch { throw fail('INVALID_TON_ADDRESS'); }
}
export function displayAddress(value, bounceable = false) { return Address.parseRaw(address(value)).toString({ bounceable, testOnly: false, urlSafe: true }); }
export function atomic(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,35}$/.test(value) || BigInt(value) >= 2n ** 120n) throw fail('INVALID_TON_AMOUNT');
  return BigInt(value);
}
export function assetId(master = null) { return master ? TON.id + ':jetton:' + address(master) : TON.id + ':native'; }
export function transactionHash(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value)) throw fail('INVALID_TON_TRANSACTION_HASH');
  return value.toLowerCase();
}
