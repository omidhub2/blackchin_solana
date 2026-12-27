import { randomUUID } from 'node:crypto';
import { getAddress, Interface, Transaction, ZeroAddress } from 'ethers';
import { parseAtomic, formatAtomic } from '../../src/core/networks/amounts.js';
export { canonical, digest, protocolError as fail } from '../../src/core/networks/canonical.js';
import { protocolError as fail } from '../../src/core/networks/canonical.js';

export { parseAtomic, formatAtomic, randomUUID, Transaction };
export const ERC20 = new Interface(['function transfer(address to,uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)', 'function decimals() view returns (uint8)',
  'function name() view returns (string)', 'function symbol() view returns (string)',
  'event Transfer(address indexed from,address indexed to,uint256 value)']);
export const EVM_NETWORKS = Object.freeze({ 'ethereum-mainnet': { chainId: '1', symbol: 'ETH', feeMode: 'eip1559' },
  'polygon-mainnet': { chainId: '137', symbol: 'POL', feeMode: 'eip1559' },
  'bsc-mainnet': { chainId: '56', symbol: 'BNB', feeMode: 'legacy' } });
export function address(value) {
  try { const result = getAddress(value); if (result === ZeroAddress) throw Error(); return result.toLowerCase(); }
  catch { throw fail('INVALID_EVM_ADDRESS', 'Enter a valid non-zero EVM address.', 400); }
}
export function id(value) { if (typeof value !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value)) throw fail('INVALID_IDENTIFIER', 'Invalid identifier', 400); return value; }
export function amount(value) { if (typeof value !== 'string' || !/^[1-9]\d{0,77}$/.test(value) || BigInt(value) >= 2n ** 256n) throw fail('INVALID_ATOMIC_AMOUNT', 'Positive integer amount required', 400); return value; }
export function network(value) { const result = Object.hasOwn(EVM_NETWORKS,value) ? EVM_NETWORKS[value] : null; if (!result) throw fail('EVM_NETWORK_NOT_SUPPORTED', 'Unsupported EVM network', 404); return { id: value, ...result }; }
export function assetId(networkId, contract = null) { network(networkId); return networkId + (contract ? ':erc20:' + address(contract) : ':native'); }
export function transferCall(asset, to, atomic) {
  address(to); amount(atomic);
  if (!['native','erc20'].includes(asset?.kind)) throw fail('INVALID_ASSET');
  if (['bsc-mainnet:erc20:0xfb5b838b6cfeedc2873ab27866079ac55363d37e','bsc-mainnet:erc20:0xc748673057861a797275cd8a068abb95a902e8de'].includes(asset.id))
    throw fail('TOKEN_TRANSFER_ADAPTER_REQUIRED','This token requires a dedicated transfer-tax adapter. Balance and deposit tracking remain available.',400);
  return asset.kind === 'native' ? { to: address(to), value: atomic, data: '0x' }
    : { to: address(asset.contract_address), value: '0', data: ERC20.encodeFunctionData('transfer', [to, atomic]) };
}
export function assertSignedIntent(raw, context) {
  const tx = Transaction.from(raw);
  const expected = transferCall(context.asset, context.to, context.amountAtomic);
  const sponsorship = context.sponsorship;
  const validGasPrice = sponsorship
    ? context.networkId === 'bsc-mainnet' && context.chainId === '56' &&
      context.accountIndex > 0 && context.asset.kind === 'erc20' &&
      sponsorship.provider === 'megafuel' && sponsorship.payer === address(context.to) &&
      /^[0-9a-f]{64}$/.test(sponsorship.policyBinding ?? '') &&
      tx.type === 0 && tx.gasPrice === 0n
    : (tx.gasPrice ?? tx.maxFeePerGas ?? 0n) > 0n;
  if (tx.chainId.toString() !== context.chainId || address(tx.to) !== expected.to || tx.value.toString() !== expected.value ||
      tx.data.toLowerCase() !== expected.data.toLowerCase() || tx.unsignedHash !== context.unsignedHash ||
      ![0, 2].includes(tx.type) || tx.gasLimit <= 0n || !validGasPrice ||
      tx.gasLimit * (tx.gasPrice ?? tx.maxFeePerGas) > BigInt(context.maxFeeAtomic) ||
      tx.accessList?.length || tx.authorizationList?.length || tx.blobs?.length) throw fail('SIGNING_INTENT_MISMATCH');
  if (tx.isSigned() && address(tx.from) !== address(context.from)) throw fail('SIGNER_ADDRESS_MISMATCH');
  return tx;
}
