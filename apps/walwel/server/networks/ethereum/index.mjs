import { createCoreNetwork } from "../shared/core-network.mjs";
import { evmAddress } from "../shared/evm-address.mjs";
export const createAdapter = (network, context) =>
  createCoreNetwork(network, context, evmAddress);
