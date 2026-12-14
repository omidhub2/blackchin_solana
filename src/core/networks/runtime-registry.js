import { networkById, networkOperationKey } from './catalog.js';

export const ADAPTER_METHODS = Object.freeze([
  'verifyNetworkIdentity', 'validateAddress', 'getBalance', 'estimateTransfer',
  'prepareTransfer', 'validateSigningIntent', 'broadcastSigned', 'getTransactionStatus', 'scanDeposits'
]);

// Future adapters register explicitly. There is no default network or fallback adapter.
// This foundation is NOT attached to the existing Solana transaction pipeline.
export function createNetworkRuntimeRegistry() {
  const runtimes = new Map();
  return Object.freeze({
    register({ networkId, adapter, workers }) {
      const network = networkById(networkId);
      if (runtimes.has(networkId)) throw new Error('Runtime already registered');
      if (!adapter || adapter.family !== network.family || adapter.networkId !== networkId ||
          !ADAPTER_METHODS.every(method => typeof adapter[method] === 'function')) throw new TypeError('Complete network-bound adapter required');
      if (!workers || !['scanner', 'reconciler'].every(key => workers[key]?.networkId === networkId &&
          typeof workers[key]?.start === 'function' && typeof workers[key]?.stop === 'function')) throw new TypeError('Independent network-bound workers required');
      const boundAdapter = Object.freeze({ family: network.family, networkId,
        ...Object.fromEntries(ADAPTER_METHODS.map(method => [method, adapter[method].bind(adapter)])) });
      const boundWorkers = Object.freeze(Object.fromEntries(['scanner', 'reconciler'].map(key => [key,
        Object.freeze({ networkId, start: workers[key].start.bind(workers[key]), stop: workers[key].stop.bind(workers[key]) })])));
      const entry = Object.freeze({ networkId, adapter: boundAdapter,
        workers: boundWorkers, operationKey: (tenant, kind, ref) => networkOperationKey(networkId, tenant, kind, ref) });
      runtimes.set(networkId, entry);
      return entry;
    },
    require(networkId) {
      networkById(networkId);
      const runtime = runtimes.get(networkId);
      if (!runtime) throw new Error('Network runtime is not installed');
      return runtime;
    },
    list() { return [...runtimes.keys()]; }
  });
}
