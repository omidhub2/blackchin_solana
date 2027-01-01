import { fail } from "../../auth.mjs";
import { formatAtomic } from "../../../../../src/core/networks/amounts.js";
import { atomic } from "../shared/amount.mjs";
import { transactionLink } from "../../../shared/networks.mjs";

// Solana uses the original custody API and its persisted action format.
export function createSolanaAdapter(
  n,
  { db, core, legacy, network, executionEnabled },
) {
  return {
    storageNetwork: network,
    health: () => ({
      ...n,
      environment: "mainnet",
      runtimeAvailable: executionEnabled,
      withdrawalsEnabled: executionEnabled,
    }),
    createRoot: (user, input) => legacy.createRoot(user, input),
    createAccount: (user, id, input) => legacy.createAccount(user, id, input),
    confirm: (user, id, totp) => legacy.confirm(user, id, totp),
    action: async (user, id) => ({
      ...(await legacy.action(user, id)),
      networkId: n.id,
    }),
    resumeSetup: (user, id, totp) => legacy.resumeSetup(user, id, totp),
    async metadata(user) {
      const preferences = (
        await db.query(
          "SELECT asset_id,visible FROM walwel_asset_preferences WHERE user_id=$1 AND network_id=$2",
          [user.id, n.id],
        )
      ).rows;
      return [
        {
          id: n.id + ":native",
          symbol: "SOL",
          name: "Solana",
          kind: "native",
          decimals: 9,
          contract: null,
          visible: true,
          transferSupported: true,
        },
        {
          id: n.id + ":usdt",
          symbol: "USDT",
          name: "Tether USD",
          kind: "spl",
          decimals: 6,
          contract: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
          visible:
            preferences.find((p) => p.asset_id === n.id + ":usdt")?.visible ??
            true,
          transferSupported: false,
        },
      ];
    },
    async balance(row, a) {
      if (a.kind === "spl") {
        const r = await core.request(
          "GET",
          "/wallets/" + row.public_key + "/usdt-balance",
          { timeoutMs: 15000 },
        );
        if (
          r.network !== network ||
          r.publicKey !== row.public_key ||
          r.mint !== a.contract ||
          r.symbol !== a.symbol ||
          r.decimals !== a.decimals ||
          !atomic(r.amountAtomic)
        )
          throw fail(
            "Token balance identity mismatch.",
            "CORE_IDENTITY_MISMATCH",
            503,
          );
        return {
          amountAtomic: r.amountAtomic,
          amount: formatAtomic(r.amountAtomic, a.decimals),
        };
      }
      const r = await core.request(
        "GET",
        "/wallets/" + row.public_key + "/balance",
        { timeoutMs: 15000 },
      );
      if (
        r.network !== network ||
        r.publicKey !== row.public_key ||
        !atomic(String(r.lamports))
      )
        throw fail("Balance identity mismatch.", "CORE_IDENTITY_MISMATCH", 503);
      return {
        amountAtomic: String(r.lamports),
        amount: formatAtomic(String(r.lamports), 9),
      };
    },
    prepare(user, input) {
      if (input.assetId !== undefined && input.assetId !== n.id + ":native")
        throw fail("Select SOL on this network.", "ASSET_NOT_FOUND", 404);
      return legacy.prepare(user, {
        ...input,
        amountSol: input.amount ?? input.amountSol,
      });
    },
    async activity(user, id) {
      const result = await legacy.activity(user, id);
      return {
        items: result.items.map((r) => ({
          ...r,
          networkId: n.id,
          assetId: n.id + ":native",
          symbol: "SOL",
          amount: r.amountLamports
            ? formatAtomic(String(r.amountLamports), 9)
            : null,
          hash: r.signature,
          explorerUrl: transactionLink(n.id, r.signature),
        })),
      };
    },
  };
}
