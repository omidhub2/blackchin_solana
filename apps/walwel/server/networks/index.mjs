import { walletNetworks } from "../../shared/networks.mjs";
import { createSolanaAdapter } from "./solana/index.mjs";
import { createAdapter as bnb } from "./bnb/index.mjs";
import { createAdapter as ethereum } from "./ethereum/index.mjs";
import { createAdapter as polygon } from "./polygon/index.mjs";
import { createAdapter as tron } from "./tron/index.mjs";
import { createAdapter as ton } from "./ton/index.mjs";

const factories = {
  "solana-mainnet": createSolanaAdapter,
  "bsc-mainnet": bnb,
  "ethereum-mainnet": ethereum,
  "polygon-mainnet": polygon,
  "tron-mainnet": tron,
  "ton-mainnet": ton,
};

export function createNetworkAdapters(context) {
  return new Map(
    walletNetworks.map((network) => [
      network.id,
      factories[network.id](network, context),
    ]),
  );
}
