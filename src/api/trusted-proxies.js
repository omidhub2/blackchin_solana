import { isIP } from 'node:net';

// Explicit IP/CIDR allowlist; booleans and hop counts would trust an
// attacker-controlled forwarded chain on an unexpectedly exposed listener.
export function trustedProxies(value) {
  if (!value) return false;
  const entries = value.split(',').map(entry => entry.trim());
  if (entries.length > 16 || entries.some(entry => {
    const [address, prefix, extra] = entry.split('/');
    const family = isIP(address);
    return !family || extra !== undefined || (prefix !== undefined &&
      (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (family === 4 ? 32 : 128)));
  })) throw new Error('API_TRUSTED_PROXIES must be a comma-separated IP/CIDR allowlist');
  return entries;
}
