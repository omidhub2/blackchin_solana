import { fail } from "../../auth.mjs";
import { formatAtomic } from "../../../../../src/core/networks/amounts.js";
import { atomic } from "./amount.mjs";
import { transactionLink } from "../../../shared/networks.mjs";

// Identical custody API contract for the five scoped network services.
export function createCoreNetwork(n, { db, core, executionEnabled }, policy) {
  let healthCache, saved;
  const api = (path, options = {}) =>
    core.request(
      options.body === undefined ? "GET" : "POST",
      "/networks/" + n.id + path,
      options,
    );
  return {
    ...policy,
    storageNetwork: n.id,
    request: api,
    async health() {
      if (!healthCache || healthCache.expires < Date.now()) {
        try {
          const h = await api("/health", { timeoutMs: 5000 });
          healthCache = {
            expires: Date.now() + 20000,
            available:
              h.networkId === n.id &&
              h.chainId === n.chainId &&
              h.ready === true &&
              h.executionReady === true,
            withdrawalsEnabled: h.withdrawalsEnabled === true,
          };
        } catch {
          healthCache = {
            expires: Date.now() + 5000,
            available: false,
            withdrawalsEnabled: false,
          };
        }
      }
      return {
        ...n,
        environment: "mainnet",
        runtimeAvailable: executionEnabled && healthCache.available,
        withdrawalsEnabled: executionEnabled && healthCache.withdrawalsEnabled,
      };
    },
    async metadata(user) {
      if (!saved || saved.expires < Date.now()) {
        const result = await api("/assets", { timeoutMs: 10000 });
        if (!Array.isArray(result.items))
          throw fail(
            "Asset catalog unavailable.",
            "CORE_IDENTITY_MISMATCH",
            503,
          );
        const assets = result.items
          .filter((r) => r.enabled === true)
          .map((r) => {
            if (
              r.network_id !== n.id ||
              !r.id?.startsWith(n.id + ":") ||
              !Number.isInteger(r.decimals) ||
              r.decimals < 0 ||
              r.decimals > 36 ||
              !["native", "erc20", "trc20", "jetton"].includes(r.kind) ||
              !/^[A-Za-z0-9._-]{1,16}$/.test(r.symbol)
            )
              throw fail(
                "Asset identity mismatch.",
                "CORE_IDENTITY_MISMATCH",
                503,
              );
            return {
              id: r.id,
              symbol: r.symbol,
              name: r.symbol,
              kind: r.kind,
              decimals: r.decimals,
              contract: r.contract_address ?? r.master_address ?? null,
              transferSupported: !policy.blockedAssets?.includes(r.id),
            };
          });
        if (
          assets.filter(
            (r) =>
              r.kind === "native" &&
              r.symbol === n.symbol &&
              r.decimals === n.decimals,
          ).length !== 1
        )
          throw fail(
            "Native asset identity mismatch.",
            "CORE_IDENTITY_MISMATCH",
            503,
          );
        saved = { assets, expires: Date.now() + 30000 };
      }
      const preferences = (
        await db.query(
          "SELECT asset_id,visible FROM walwel_asset_preferences WHERE user_id=$1 AND network_id=$2",
          [user.id, n.id],
        )
      ).rows;
      return saved.assets.map((a) => ({
        ...a,
        visible:
          a.kind === "native" ||
          (preferences.find((p) => p.asset_id === a.id)?.visible ??
            ["USDT", "USDT0", "USDC"].includes(a.symbol)),
      }));
    },
    async balance(row, a) {
      const r = await api(
        "/accounts/" +
          encodeURIComponent(row.core_account_id) +
          "/balance?assetId=" +
          encodeURIComponent(a.id),
        { timeoutMs: 6000 },
      );
      if (
        r.networkId !== n.id ||
        r.accountId !== row.core_account_id ||
        r.assetId !== a.id ||
        r.decimals !== a.decimals ||
        r.symbol !== a.symbol ||
        !atomic(r.amountAtomic)
      )
        throw fail("Balance identity mismatch.", "CORE_IDENTITY_MISMATCH", 503);
      return {
        amountAtomic: r.amountAtomic,
        amount: formatAtomic(r.amountAtomic, a.decimals),
        ...(typeof r.activated === "boolean" ? { activated: r.activated } : {}),
      };
    },
    verifyWithdrawalHash(result) {
      if (
        policy.requireConfirmedHash &&
        result.status === "confirmed" &&
        !transactionLink(n.id, result.hash)
      )
        throw fail(
          "Finalized transaction hash missing.",
          "CORE_IDENTITY_MISMATCH",
          503,
        );
    },
  };
}
