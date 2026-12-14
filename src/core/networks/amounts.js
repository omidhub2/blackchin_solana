// No floating point and no Solana dependency. Asset decimals come from trusted metadata.
function precision(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new TypeError('Invalid asset decimals');
}
export function parseAtomic(value, decimals) {
  precision(decimals);
  if (typeof value !== 'string' || value.length > 120 || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(value)) throw new TypeError('Plain decimal string required');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw new RangeError('Too many decimal places');
  const amount = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount >= 2n ** 256n) throw new RangeError('Amount exceeds supported integer range');
  return amount.toString();
}
export function formatAtomic(value, decimals) {
  precision(decimals);
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || value.length > 78 || BigInt(value) >= 2n ** 256n) throw new TypeError('Unsigned atomic integer string required');
  if (decimals === 0) return value;
  const padded = value.padStart(decimals + 1, '0');
  const tail = padded.slice(-decimals).replace(/0+$/, '');
  return padded.slice(0, -decimals) + (tail ? '.' + tail : '');
}
