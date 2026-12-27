import {tokenIconCatalog} from '../shared/token-icon-catalog.mjs';
import {normalizeTonAddress} from '../../../src/core/networks/ton-address.js';

const catalogs: Record<string, Record<string, string>> = tokenIconCatalog;
const evmNetworks = new Set(['bsc-mainnet', 'ethereum-mainnet', 'polygon-mainnet']);

export function assetIconSource(networkId: string, asset: {kind: string; contract: string | null}) {
  if (asset.kind === 'native') return '/networks/' + networkId + '.png';
  if (!asset.contract) return null;
  let contract = asset.contract;
  if (evmNetworks.has(networkId)) contract = contract.toLowerCase();
  if (networkId === 'ton-mainnet') {
    try { contract = normalizeTonAddress(contract); } catch { return null; }
  }
  return catalogs[networkId]?.[contract] ?? null;
}
