import test from 'node:test';
import assert from 'node:assert/strict';
import { NETWORKS, networkById, networkCatalog, assertLegacyNetworkSelection, networkOperationKey } from '../src/core/networks/catalog.js';
import { parseAtomic, formatAtomic } from '../src/core/networks/amounts.js';
import { defaultNetworkProfile, validateNetworkProfile } from '../src/core/networks/profile.js';
import { ADAPTER_METHODS, createNetworkRuntimeRegistry } from '../src/core/networks/runtime-registry.js';

test('catalog is immutable and only the already configured Solana runtime is available', () => {
  for (const [legacy, id] of [['mainnet-beta', 'solana-mainnet'], ['devnet', 'solana-devnet'], ['testnet', 'solana-testnet']]) {
    const catalog = networkCatalog(legacy);
    assert.equal(catalog.currentNetworkId, id);
    assert.deepEqual(catalog.items.filter(row => row.runtimeAvailable).map(row => row.id), [id]);
    assert.equal(catalog.items.find(row => row.id === 'bsc-mainnet').capabilities.submitTransfer, false);
    assertLegacyNetworkSelection(undefined, legacy);
    assertLegacyNetworkSelection(id, legacy);
    assert.throws(() => assertLegacyNetworkSelection('bsc-mainnet', legacy), error => error.code === 'NETWORK_EXECUTION_UNAVAILABLE');
  }
  assert.equal(networkCatalog('unknown').currentNetworkId, null);
  assert.throws(() => assertLegacyNetworkSelection(null, 'mainnet-beta'));
  assert.throws(() => assertLegacyNetworkSelection('solana-devnet', 'mainnet-beta'));
  assert.throws(() => networkById('__proto__'));
  assert.throws(() => { NETWORKS[0].identity.genesisHash = 'changed'; });
});

test('network/tenant operation namespaces cannot collide or fall back', () => {
  const keys = [networkOperationKey('bsc-mainnet', '1', 'send', 'same-key'),
    networkOperationKey('ethereum-mainnet', '1', 'send', 'same-key'),
    networkOperationKey('bsc-mainnet', '2', 'send', 'same-key'),
    networkOperationKey('bsc-mainnet', '1', 'derive', 'same-key')];
  assert.equal(new Set(keys).size, 4);
  assert.notEqual(networkOperationKey('bsc-mainnet', 'a', 'b:c', 'd'), networkOperationKey('bsc-mainnet', 'a:b', 'c', 'd'));
  assert.throws(() => networkOperationKey('unknown', '1', 'send', 'id'));
});

test('amounts preserve atomic precision for Solana, EVM, BTC, DOGE and TRON without floats', () => {
  for (const decimals of [0, 6, 8, 9, 18, 36]) {
    const value = decimals ? '1.' + '0'.repeat(decimals - 1) + '1' : '1';
    assert.equal(formatAtomic(parseAtomic(value, decimals), decimals), value);
  }
  assert.equal(parseAtomic('1.000000000000000001', 18), '1000000000000000001');
  assert.equal(formatAtomic('0', 18), '0');
  for (const value of [1, '-1', '+1', '01', '1e18', '.1', '1.', ' 1', 'NaN']) assert.throws(() => parseAtomic(value, 18));
  assert.throws(() => parseAtomic('0.000000001', 8));
  assert.throws(() => parseAtomic((2n ** 256n).toString(), 0));
  assert.throws(() => formatAtomic('1', 37));
});

test('profile validation keeps chain-specific settings and rejects secrets/activation switches', () => {
  const bsc = defaultNetworkProfile('bsc-mainnet');
  assert.deepEqual(bsc.parameters, { gasLimitCeiling: null });
  assert.equal(validateNetworkProfile('bsc-mainnet', { rpcSecretRef: 'secret:bsc/mainnet/primary' }).rpcSecretRef, 'secret:bsc/mainnet/primary');
  for (const profile of [{ enabled: true }, { rpcSecretRef: 'https://rpc.example/?apiKey=secret' },
    { rpcSecretRef: 'actual-api-key' }, { maxFeeAtomic: 123 }, { requiredConfirmations: 0 },
    { parameters: { energyLimit: '100' } }, { parameters: { gasLimitCeiling: '1e5' } }]) {
    assert.throws(() => validateNetworkProfile('bsc-mainnet', profile), error => error.code === 'INVALID_NETWORK_PROFILE');
  }
  assert.deepEqual(Object.keys(defaultNetworkProfile('tron-mainnet').parameters), ['energyLimit', 'bandwidthLimit']);
  assert.deepEqual(Object.keys(defaultNetworkProfile('bitcoin-mainnet').parameters), ['feeRateCeiling']);
});

test('runtime registry is empty by default and requires exact network-bound adapters and workers', () => {
  const registry = createNetworkRuntimeRegistry();
  assert.deepEqual(registry.list(), []);
  assert.throws(() => registry.require('bsc-mainnet'), /not installed/);
  const adapter = { family: 'evm', networkId: 'bsc-mainnet', ...Object.fromEntries(ADAPTER_METHODS.map(name => [name, async () => {}])) };
  const worker = { networkId: 'bsc-mainnet', async start() {}, async stop() {} };
  assert.throws(() => registry.register({ networkId: 'ethereum-mainnet', adapter, workers: { scanner: worker, reconciler: worker } }));
  const bsc = registry.register({ networkId: 'bsc-mainnet', adapter, workers: { scanner: worker, reconciler: worker } });
  assert.equal(registry.require('bsc-mainnet'), bsc);
  assert.throws(() => registry.require('ethereum-mainnet'), /not installed/);
  assert.throws(() => registry.register({ networkId: 'bsc-mainnet', adapter, workers: {} }));
  assert.equal(bsc.operationKey('1', 'send', 'id'), networkOperationKey('bsc-mainnet', '1', 'send', 'id'));
});

test('runtime registry preserves class method receivers without sharing adapter dispatch', async () => {
  class Adapter { family = 'evm'; networkId = 'ethereum-mainnet'; }
  for (const name of ADAPTER_METHODS) Adapter.prototype[name] = function () { return this.networkId; };
  const registry = createNetworkRuntimeRegistry();
  const worker = { networkId: 'ethereum-mainnet', start() { return this.networkId; }, stop() {} };
  const entry = registry.register({ networkId: 'ethereum-mainnet', adapter: new Adapter(), workers: { scanner: worker, reconciler: worker } });
  assert.equal(await entry.adapter.verifyNetworkIdentity(), 'ethereum-mainnet');
  assert.equal(await entry.workers.scanner.start(), 'ethereum-mainnet');
  assert.throws(() => { entry.adapter.networkId = 'bsc-mainnet'; });
});
