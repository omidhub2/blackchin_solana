import { createCoreNetwork } from "../shared/core-network.mjs";
import { evmAddress } from "../shared/evm-address.mjs";
export const createAdapter = (network, context) =>
  createCoreNetwork(network, context, {
    ...evmAddress,
    sponsoredFees: true,
    blockedAssets: [
      "bsc-mainnet:erc20:0xfb5b838b6cfeedc2873ab27866079ac55363d37e",
      "bsc-mainnet:erc20:0xc748673057861a797275cd8a068abb95a902e8de",
    ],
  });
