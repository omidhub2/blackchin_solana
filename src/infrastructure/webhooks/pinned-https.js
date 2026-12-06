import https from 'node:https';
import net from 'node:net';
import { validateWebhookDestination } from '../security/ssrf-guard.js';

/** Resolve once, validate every answer, and connect only to that approved set.
 * Keep the URL hostname for TLS certificate verification and SNI. No redirects,
 * proxy environment, pooled sockets, or unbounded response bodies are used.
 */
export async function pinnedHttpsRequest(url, options, {
  validate = validateWebhookDestination,
  request = https.request
} = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  const destination = await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(validate(url)).then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
  });
  signal?.throwIfAborted();
  if (!destination.ok || !destination.addresses?.length) throw new Error('Webhook destination rejected');
  const addresses = destination.addresses.map(address => ({ address, family: net.isIP(address) }));
  return new Promise((resolve, reject) => {
    const req = request(destination.url, {
      method: options.method,
      headers: options.headers,
      signal,
      agent: false,
      rejectUnauthorized: true,
      lookup(_hostname, lookupOptions, callback) {
        // Node's connector may ask for all addresses (Happy Eyeballs).
        if (lookupOptions?.all) return callback(null, addresses);
        const selected = addresses.find(item => !lookupOptions?.family || item.family === lookupOptions.family);
        if (!selected) return callback(new Error('No approved address for requested family'));
        callback(null, selected.address, selected.family);
      }
    }, response => {
      resolve({ status: response.statusCode });
      response.destroy();
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
