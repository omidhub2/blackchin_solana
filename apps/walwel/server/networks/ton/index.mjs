import { createCoreNetwork } from "../shared/core-network.mjs";
import { normalizeTonAddress } from "../../../../../src/core/networks/ton-address.js";
export const createAdapter = (network, context) =>
  createCoreNetwork(network, context, {
    address(value) {
      try {
        normalizeTonAddress(value);
        return true;
      } catch {
        return false;
      }
    },
    equal(a, b) {
      try {
        return normalizeTonAddress(a) === normalizeTonAddress(b);
      } catch {
        return false;
      }
    },
    normalize: normalizeTonAddress,
    sponsoredFees: true,
    requireConfirmedHash: true,
  });
