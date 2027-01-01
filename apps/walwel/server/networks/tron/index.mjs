import { createCoreNetwork } from "../shared/core-network.mjs";
export const createAdapter = (network, context) =>
  createCoreNetwork(network, context, {
    address: (value) =>
      typeof value === "string" && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value),
    equal: (a, b) => typeof a === "string" && typeof b === "string" && a === b,
    normalize: (value) => value,
  });
