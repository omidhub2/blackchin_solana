import { createHash } from 'node:crypto';
export function protocolError(code, message = code, statusCode = 409) { return Object.assign(new Error(message), { code, statusCode }); }
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  if (value === undefined || typeof value === 'bigint' || typeof value === 'number' && !Number.isSafeInteger(value)) throw protocolError('INVALID_CANONICAL_VALUE');
  return JSON.stringify(value);
}
export const digest = value => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');
