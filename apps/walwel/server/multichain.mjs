import { assertWalletDestination } from "./child-destination.mjs";
import { createNetworkAdapters } from "./networks/index.mjs";
import { atomic } from "./networks/shared/amount.mjs";
import { randomUUID } from "node:crypto";
import { fail } from "./auth.mjs";
import { walletNetworks, transactionLink } from "../shared/networks.mjs";
import {
  parseAtomic,
  formatAtomic,
} from "../../../src/core/networks/amounts.js";

const uid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const pending = (state) => ["executing", "under_review"].includes(state);
export function createMultichainWallets({
  db,
  core,
  auth,
  legacy,
  tenantId,
  network,
  executionEnabled = false,
  transferProofCodec = null,
}) {
  if (network !== "mainnet-beta")
    throw Error(
      "Walwel multichain requires the existing Mainnet custody identity",
    );
  // Keep action state, MFA and account ownership in the shared orchestration layer.
  const adapters = createNetworkAdapters({
    db,
    core,
    legacy,
    network,
    executionEnabled,
  });
  const adapter = (n) => adapters.get(n.id);
  const solana = adapters.get("solana-mainnet");
  let reconciling = null,
    stopping = false;
  const selected = (id = "solana-mainnet") => {
    const n = walletNetworks.find((n) => n.id === id);
    if (!n)
      throw fail(
        "Select a supported Mainnet network.",
        "NETWORK_EXECUTION_UNAVAILABLE",
        409,
      );
    return n;
  };
  const localNetwork = (n) => adapter(n).storageNetwork;
  const selectOwned = (row, id) => {
    const n = selected(row.chain === "solana" ? "solana-mainnet" : row.network);
    if (id !== undefined && id !== n.id)
      throw fail(
        "The wallet belongs to a different network.",
        "NETWORK_MISMATCH",
        409,
      );
    return n;
  };
  const ready = () => {
    if (!executionEnabled)
      throw fail(
        "Wallet execution is awaiting activation.",
        "EXECUTION_DISABLED",
        503,
      );
  };
  const api = (n, path, options) => adapter(n).request(path, options);
  const address = (n, value) => adapter(n).address(value);
  const equal = (n, a, b) => adapter(n).equal(a, b);
  async function owned(user, id, networkId) {
    if (!uid(id)) throw fail("Wallet not found.", "NOT_FOUND", 404);
    const row = (
      await db.query(
        "SELECT a.*,r.core_hd_id,r.label AS root_label,r.state AS root_state FROM walwel_accounts a JOIN walwel_roots r ON r.id=a.root_id AND r.user_id=a.user_id WHERE a.id=$1 AND a.user_id=$2",
        [id, user.id],
      )
    ).rows[0];
    if (!row) throw fail("Wallet not found.", "NOT_FOUND", 404);
    selectOwned(row, networkId);
    return row;
  }
  async function current(client, user) {
    const row = (
      await client.query(
        "SELECT status,auth_version FROM walwel_users WHERE id=$1 FOR UPDATE",
        [user.id],
      )
    ).rows[0];
    if (
      row?.status !== "active" ||
      String(row.auth_version) !== String(user.auth_version)
    )
      throw fail(
        "Your account authentication changed. Sign in again.",
        "AUTH_CHANGED",
        409,
      );
  }
  async function update(action, state, result) {
    await db.query(
      "UPDATE walwel_actions SET state=$2,result=$3::jsonb,updated_at=now() WHERE id=$1 AND user_id=$4",
      [action.id, state, JSON.stringify(result), action.user_id],
    );
  }
  const metadata = (user, n) => adapter(n).metadata(user);
  async function asset(user, n, key) {
    const row = (await metadata(user, n)).find((r) => r.id === key);
    if (!row)
      throw fail(
        "This asset is not enabled on the selected network.",
        "ASSET_NOT_FOUND",
        404,
      );
    return row;
  }
  async function coreAccount(user, row, n) {
    const result = await api(
      n,
      "/accounts?rootId=" + encodeURIComponent(row.core_hd_id),
    );
    const found = result.items?.find((a) => a.id === row.core_account_id);
    if (
      !found ||
      found.network_id !== n.id ||
      String(found.tenant_id) !== String(tenantId) ||
      found.root_id !== row.core_hd_id ||
      Number(found.account_index) !== row.account_index ||
      !equal(n, found.address, row.public_key)
    )
      throw fail(
        "Wallet identity could not be verified.",
        "CORE_IDENTITY_MISMATCH",
        503,
      );
    return found;
  }
  const balance = (_user, row, n, a) => adapter(n).balance(row, a);
  async function beginSetup(user, input, root = null) {
    ready();
    const n = selected(input.networkId),
      client = await db.connect();
    try {
      await client.query("BEGIN");
      await current(client, user);
      if (
        (
          await client.query(
            "SELECT id FROM walwel_actions WHERE user_id=$1 AND kind IN('create_wallet','create_account') AND state IN('executing','under_review')",
            [user.id],
          )
        ).rows.length
      )
        throw fail(
          "A wallet setup is already in progress. Check its status first.",
          "SETUP_IN_PROGRESS",
          409,
        );
      if (!root) {
        const existing = await client.query(
          "SELECT r.id FROM walwel_roots r WHERE r.user_id=$1 AND r.network=$2 AND NOT EXISTS (SELECT 1 FROM walwel_accounts a WHERE a.root_id=r.id AND a.kind='hot') LIMIT 1",
          [user.id, n.id],
        );
        if (existing.rows.length)
          throw fail(
            "This network already has an HD wallet. Add a Child account instead.",
            "HD_WALLET_EXISTS",
            409,
          );
        if (
          (
            await client.query(
              "SELECT count(*)::int AS n FROM walwel_roots WHERE user_id=$1 AND network=$2",
              [user.id, n.id],
            )
          ).rows[0].n >= 5
        )
          throw fail("Wallet root limit reached.", "WALLET_LIMIT", 409);
      }
      const step = await auth.consumeMfa(client, user, input.totp),
        id = randomUUID(),
        rootId = root?.id ?? randomUUID();
      const request = {
        networkId: n.id,
        rootId,
        label: input.label,
        kind: input.kind ?? "hd_child",
        index: root ? null : 0,
        deriveStarted: false,
      };
      if (!root)
        await client.query(
          "INSERT INTO walwel_roots(id,user_id,label,chain,network) VALUES($1,$2,$3,$4,$5)",
          [rootId, user.id, input.label, n.family, n.id],
        );
      await client.query(
        "INSERT INTO walwel_actions(id,user_id,kind,request,mfa_step,auth_version,state) VALUES($1,$2,$3,$4::jsonb,$5,$6,'executing')",
        [
          id,
          user.id,
          root ? "create_account" : "create_wallet",
          JSON.stringify(request),
          step,
          user.auth_version,
        ],
      );
      await client.query("COMMIT");
      return {
        id,
        user_id: user.id,
        kind: root ? "create_account" : "create_wallet",
        request,
        auth_version: user.auth_version,
        state: "executing",
      };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async function patch(action, value) {
    await db.query(
      "UPDATE walwel_actions SET request=request||$2::jsonb,updated_at=now() WHERE id=$1 AND user_id=$3",
      [action.id, JSON.stringify(value), action.user_id],
    );
    Object.assign(action.request, value);
  }
  async function progress(user, action) {
    const n = selected(action.request.networkId);
    const active = (
      await db.query(
        "SELECT id FROM walwel_users WHERE id=$1 AND status='active' AND auth_version=$2",
        [user.id, action.auth_version],
      )
    ).rows;
    if (!active.length)
      throw fail(
        "Wallet setup needs a fresh authenticated session.",
        "AUTH_CHANGED",
        409,
      );
    const root = (
      await db.query(
        "SELECT * FROM walwel_roots WHERE id=$1 AND user_id=$2 AND network=$3",
        [action.request.rootId, user.id, n.id],
      )
    ).rows[0];
    if (!root) throw fail("Wallet setup not found.", "NOT_FOUND", 404);
    if (!root.core_hd_id) {
      const found = (await api(n, "/hd-wallets")).items?.filter(
        (r) =>
          r.owner_id === root.id &&
          r.network_id === n.id &&
          String(r.tenant_id) === String(tenantId),
      );
      if (found?.length !== 1)
        return { id: action.id, state: "under_review", rootId: root.id };
      root.core_hd_id = found[0].id;
      await db.query(
        "UPDATE walwel_roots SET core_hd_id=$2,state=$3 WHERE id=$1 AND user_id=$4 AND core_hd_id IS NULL",
        [root.id, root.core_hd_id, "provisioning", user.id],
      );
    }
    // Only a new root needs the root operation to finish. Older active roots do
    // not depend on a tenant-wide, paginated list to add their next Child.
    if (root.state !== "active") {
      const remote = (await api(n, "/hd-wallets")).items?.find(
        (r) =>
          r.id === root.core_hd_id &&
          r.owner_id === root.id &&
          r.network_id === n.id &&
          String(r.tenant_id) === String(tenantId),
      );
      if (remote?.status !== "active")
        return { id: action.id, state: "executing", rootId: root.id };
    }
    let accounts =
      (await api(n, "/accounts?rootId=" + encodeURIComponent(root.core_hd_id)))
        .items ?? [];
    if (!action.request.deriveStarted) {
      const index =
        action.kind === "create_wallet"
          ? 0
          : accounts.reduce(
              (v, r) => Math.max(v, Number(r.account_index) + 1),
              0,
            );
      if (!Number.isSafeInteger(index) || index < 0 || index >= 50)
        throw fail("Child account limit reached.", "WALLET_LIMIT", 409);
      const claimed = await db.query(
        "UPDATE walwel_actions SET request=request||$2::jsonb,updated_at=now() WHERE id=$1 AND user_id=$3 AND COALESCE(request->>'deriveStarted','false')='false' RETURNING id",
        [action.id, JSON.stringify({ deriveStarted: true, index }), user.id],
      );
      if (!claimed.rows.length)
        return { id: action.id, state: "executing", rootId: root.id };
      Object.assign(action.request, { deriveStarted: true, index });
      const result = await api(
        n,
        "/hd-wallets/" + encodeURIComponent(root.core_hd_id) + "/accounts",
        { body: { count: 1 } },
      );
      const operation = result.operations?.[0];
      if (
        result.rootId !== root.core_hd_id ||
        !uid(operation?.operationId) ||
        !Number.isSafeInteger(operation.accountIndex)
      )
        throw fail(
          "Child setup identity mismatch.",
          "CORE_IDENTITY_MISMATCH",
          503,
        );
      await patch(action, {
        index: operation.accountIndex,
        coreOperationId: operation.operationId,
      });
      accounts =
        (
          await api(
            n,
            "/accounts?rootId=" + encodeURIComponent(root.core_hd_id),
          )
        ).items ?? [];
    }
    const child = accounts.find(
      (a) => Number(a.account_index) === action.request.index,
    );
    if (!child) return { id: action.id, state: "executing", rootId: root.id };
    if (
      child.network_id !== n.id ||
      String(child.tenant_id) !== String(tenantId) ||
      child.root_id !== root.core_hd_id ||
      !uid(child.id) ||
      !address(n, child.address) ||
      child.status !== "active"
    )
      throw fail("Child identity mismatch.", "CORE_IDENTITY_MISMATCH", 503);
    const canonical =
      n.family === "evm" ? child.address.toLowerCase() : child.address;
    const local = (
      await db.query(
        `INSERT INTO walwel_accounts(id,root_id,user_id,chain,network,public_key,account_index,kind,core_account_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(root_id,account_index) DO UPDATE SET core_account_id=EXCLUDED.core_account_id
   WHERE walwel_accounts.user_id=EXCLUDED.user_id AND walwel_accounts.network=EXCLUDED.network AND walwel_accounts.public_key=EXCLUDED.public_key AND (walwel_accounts.core_account_id IS NULL OR walwel_accounts.core_account_id=EXCLUDED.core_account_id) RETURNING id`,
        [
          randomUUID(),
          root.id,
          user.id,
          n.family,
          n.id,
          canonical,
          action.request.index,
          action.request.kind === "hot" ? "hot" : "hd_child",
          child.id,
        ],
      )
    ).rows[0];
    if (!local)
      throw fail(
        "Saved wallet conflicts with the core identity.",
        "CORE_IDENTITY_MISMATCH",
        503,
      );
    await db.query(
      "UPDATE walwel_roots SET state='active' WHERE id=$1 AND user_id=$2",
      [root.id, user.id],
    );
    const result = { rootId: root.id, accountId: local.id, networkId: n.id };
    await update(action, "completed", result);
    return { id: action.id, state: "completed", ...result };
  }
  async function ownAction(user, id, networkId) {
    if (!uid(id)) throw fail("Request not found.", "NOT_FOUND", 404);
    const row = (
      await db.query(
        "SELECT * FROM walwel_actions WHERE id=$1 AND user_id=$2",
        [id, user.id],
      )
    ).rows[0];
    if (!row) throw fail("Request not found.", "NOT_FOUND", 404);
    const n = selected(row.request.networkId ?? "solana-mainnet");
    if (networkId !== undefined && networkId !== n.id)
      throw fail(
        "Request belongs to another network.",
        "NETWORK_MISMATCH",
        409,
      );
    return row;
  }
  function withdrawalResult(action, r) {
    const request = action.request,
      n = selected(request.networkId);
    if (
      r.networkId !== n.id ||
      r.idempotencyKey !== "walwel:" + action.id ||
      r.accountId !== request.coreAccountId ||
      r.assetId !== request.assetId ||
      r.amountAtomic !== request.amountAtomic ||
      !equal(n, r.to, request.to)
    )
      throw fail(
        "Transfer result identity mismatch.",
        "CORE_IDENTITY_MISMATCH",
        503,
      );
    adapter(n).verifyWithdrawalHash(r);
    const state = ["completed", "confirmed"].includes(r.status)
      ? "completed"
      : ["failed", "rejected", "expired"].includes(r.status)
        ? "failed"
        : "under_review";
    return {
      state,
      result: {
        networkId: n.id,
        assetId: request.assetId,
        symbol: request.symbol,
        amount: request.amount,
        to: request.to,
        status: r.status,
        hash: transactionLink(n.id, r.hash) ? r.hash : null,
        code: r.errorCode ?? null,
        explorerUrl: transactionLink(n.id, r.hash),
        idempotencyKey: r.idempotencyKey,
      },
    };
  }
  const facade = {
    assertNetworkSelection(id) {
      selected(id);
    },
    async networkCatalog() {
      const items = await Promise.all(
        walletNetworks.map((n) => adapter(n).health()),
      );
      return { currentNetworkId: "solana-mainnet", items };
    },
    async overview(user, networkId = "solana-mainnet") {
      const n = selected(networkId);
      const roots = (
        await db.query(
          "SELECT id,label,chain,network,state,created_at FROM walwel_roots WHERE user_id=$1 AND network=$2 ORDER BY created_at",
          [user.id, localNetwork(n)],
        )
      ).rows;
      const rows = (
        await db.query(
          "SELECT a.*,r.core_hd_id,r.label AS root_label FROM walwel_accounts a JOIN walwel_roots r ON r.id=a.root_id AND r.user_id=a.user_id WHERE a.user_id=$1 AND a.network=$2 ORDER BY a.created_at,a.account_index",
          [user.id, localNetwork(n)],
        )
      ).rows;
      const native = {
        id: n.id + ":native",
        kind: "native",
        symbol: n.symbol,
        decimals: n.decimals,
      };
      const accounts = [];
      for (let i = 0; i < rows.length; i += 3)
        accounts.push(
          ...(await Promise.all(
            rows.slice(i, i + 3).map(async (r) => {
              let b = null,
                error = null;
              try {
                b = await balance(user, r, n, native);
              } catch {
                error = "Balance unavailable";
              }
              return {
                id: r.id,
                rootId: r.root_id,
                label: r.root_label,
                networkId: n.id,
                network: r.network,
                chain: r.chain,
                address: r.public_key,
                index: r.account_index,
                kind: r.kind,
                balanceAtomic: b?.amountAtomic ?? null,
                balanceLamports:
                  n.family === "solana" ? (b?.amountAtomic ?? null) : null,
                error,
              };
            }),
          )),
        );
      return { networkId: n.id, roots, accounts, executionEnabled };
    },
    async assets(user, networkId) {
      return {
        networkId: selected(networkId).id,
        items: await metadata(user, selected(networkId)),
      };
    },
    async accountAssets(user, id, networkId) {
      const row = await owned(user, id, networkId),
        n = selectOwned(row, networkId),
        assets = await metadata(user, n),
        items = [];
      for (let i = 0; i < assets.length; i += 2)
        items.push(
          ...(await Promise.all(
            assets.slice(i, i + 2).map(async (a) => {
              if (!a.visible) return { ...a, amountAtomic: null, amount: null };
              try {
                return {
                  ...a,
                  ...(await balance(user, row, n, a)),
                  error: null,
                };
              } catch {
                return {
                  ...a,
                  amountAtomic: null,
                  amount: null,
                  error: "Balance unavailable",
                };
              }
            }),
          )),
        );
      return { networkId: n.id, accountId: id, items };
    },
    async setAssetVisibility(user, input) {
      const n = selected(input.networkId),
        a = await asset(user, n, input.assetId);
      if (
        typeof input.visible !== "boolean" ||
        (a.kind === "native" && !input.visible)
      )
        throw fail("The network currency stays visible.");
      await db.query(
        "INSERT INTO walwel_asset_preferences(user_id,network_id,asset_id,visible) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,network_id,asset_id) DO UPDATE SET visible=EXCLUDED.visible,updated_at=now()",
        [user.id, n.id, a.id, input.visible],
      );
      return { ok: true };
    },
    async createRoot(user, input) {
      const n = selected(input.networkId);
      if (n.family === "solana") return solana.createRoot(user, input);
      if (
        typeof input.label !== "string" ||
        !input.label.trim() ||
        input.label.length > 40 ||
        !["hd_child", "hot"].includes(input.kind ?? "hd_child")
      )
        throw fail("Enter a wallet name of up to 40 characters.");
      const action = await beginSetup(user, {
        ...input,
        label: input.label.trim(),
      });
      try {
        const r = await api(n, "/hd-wallets", {
          body: {
            label: input.label.trim(),
            ownerId: action.request.rootId,
            kind: input.kind === "hot" ? "hot" : "hd",
          },
        });
        if (!uid(r.rootId) || !uid(r.operationId))
          throw fail(
            "Wallet identity mismatch.",
            "CORE_IDENTITY_MISMATCH",
            503,
          );
        await db.query(
          "UPDATE walwel_roots SET core_hd_id=$2,state='provisioning' WHERE id=$1 AND user_id=$3",
          [action.request.rootId, r.rootId, user.id],
        );
        await patch(action, { coreOperationId: r.operationId });
        return await progress(user, action);
      } catch (e) {
        await update(action, "under_review", {
          code: e.code ?? "CORE_OUTCOME_UNKNOWN",
          networkId: n.id,
        });
        return {
          id: action.id,
          state: "under_review",
          rootId: action.request.rootId,
        };
      }
    },
    async createAccount(user, id, input) {
      const root = (
        await db.query(
          "SELECT * FROM walwel_roots WHERE id=$1 AND user_id=$2",
          [id, user.id],
        )
      ).rows[0];
      if (!root) throw fail("Wallet not found.", "NOT_FOUND", 404);
      const n = selectOwned(root, input.networkId);
      if (n.family === "solana") return solana.createAccount(user, id, input);
      if (root.state !== "active")
        throw fail(
          "Wait for wallet setup to complete.",
          "SETUP_IN_PROGRESS",
          409,
        );
      if (
        (
          await db.query(
            "SELECT id FROM walwel_accounts WHERE root_id=$1 AND user_id=$2 AND kind='hot'",
            [root.id, user.id],
          )
        ).rows.length
      )
        throw fail(
          "A hot wallet has one dedicated account.",
          "HOT_WALLET_SINGLE_ACCOUNT",
          409,
        );
      const action = await beginSetup(
        user,
        { networkId: n.id, totp: input.totp, kind: "hd_child" },
        root,
      );
      try {
        return await progress(user, action);
      } catch (e) {
        await update(action, "under_review", {
          code: e.code ?? "CORE_OUTCOME_UNKNOWN",
        });
        return { id: action.id, state: "under_review" };
      }
    },
    async prepare(user, input) {
      const row = await owned(user, input.accountId, input.networkId),
        n = selectOwned(row, input.networkId);
      if (n.family === "solana") return solana.prepare(user, input);
      ready();
      const a = await asset(user, n, input.assetId);
      if (!a.transferSupported)
        throw fail(
          "Sending this token is not supported yet.",
          "TOKEN_TRANSFER_NOT_SUPPORTED",
          409,
        );
      if (!address(n, input.to) || equal(n, input.to, row.public_key))
        throw fail("Enter a different valid address on " + n.name + ".");
      await assertWalletDestination(db, user, row, input.to, (value) =>
        adapter(n).normalize(value),
      );
      let amountAtomic;
      try {
        amountAtomic = parseAtomic(input.amount, a.decimals);
        if (BigInt(amountAtomic) <= 0n) throw Error();
      } catch {
        throw fail(
          "Enter a positive amount with up to " +
            a.decimals +
            " decimal places.",
        );
      }
      await coreAccount(user, row, n);
      const r = await api(n, "/withdrawals/estimate", {
        body: {
          accountId: row.core_account_id,
          assetId: a.id,
          to: input.to,
          amount: input.amount,
        },
      });
      if (
        r.networkId !== n.id ||
        r.assetId !== a.id ||
        r.decimals !== a.decimals ||
        r.amountAtomic !== amountAtomic ||
        !atomic(r.maxFeeAtomic)
      )
        throw fail(
          "The estimate identity could not be verified.",
          "ESTIMATE_REJECTED",
          409,
        );
      const id = randomUUID(),
        to = adapter(n).normalize(input.to);
      const estimate = {
        networkId: n.id,
        from: row.public_key,
        to,
        amount: formatAtomic(amountAtomic, a.decimals),
        amountAtomic,
        symbol: a.symbol,
        assetId: a.id,
        contract: a.contract,
        feeAtomic: r.maxFeeAtomic,
        feeAmount: formatAtomic(r.maxFeeAtomic, n.decimals),
        nativeSymbol: n.symbol,
        ...(adapter(n).sponsoredFees &&
        r.feeSponsored === true &&
        equal(n, r.feePayer, to)
          ? { feeSponsored: true, feePayer: to }
          : {}),
        recipientActivated: r.recipientActivated,
        energyRequired: r.energyRequired,
        bandwidthBytes: r.bandwidthBytes,
      };
      const request = {
        networkId: n.id,
        accountId: row.id,
        coreAccountId: row.core_account_id,
        coreHdId: row.core_hd_id,
        from: row.public_key,
        index: row.account_index,
        assetId: a.id,
        symbol: a.symbol,
        decimals: a.decimals,
        amount: estimate.amount,
        amountAtomic,
        to,
        estimate,
      };
      await db.query(
        "INSERT INTO walwel_actions(id,user_id,kind,request,mfa_step,auth_version,state) VALUES($1,$2,'send',$3::jsonb,0,$4,'prepared')",
        [id, user.id, JSON.stringify(request), user.auth_version],
      );
      return {
        id,
        networkId: n.id,
        state: "prepared",
        estimate,
        expiresInSeconds: 600,
      };
    },
    async confirm(user, id, totp, networkId) {
      let action = await ownAction(user, id, networkId);
      if (!action.request.networkId) return solana.confirm(user, id, totp);
      ready();
      const n = selected(action.request.networkId),
        client = await db.connect();
      try {
        await client.query("BEGIN");
        await current(client, user);
        action = (
          await client.query(
            "SELECT * FROM walwel_actions WHERE id=$1 AND user_id=$2 FOR UPDATE",
            [id, user.id],
          )
        ).rows[0];
        if (action.kind !== "send")
          throw fail("Transfer not found.", "NOT_FOUND", 404);
        if (action.state !== "prepared") {
          await client.query("COMMIT");
          return { id, state: action.state, ...action.result };
        }
        if (
          new Date(action.expires_at).getTime() <= Date.now() ||
          String(action.auth_version) !== String(user.auth_version)
        )
          throw fail("This transfer review expired.", "CHALLENGE_EXPIRED", 409);
        const step = await auth.consumeMfa(client, user, totp);
        await client.query(
          "UPDATE walwel_actions SET state='executing',mfa_step=$2,updated_at=now() WHERE id=$1",
          [id, step],
        );
        action.mfa_step = Number(step);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        if (e.code === "23505")
          throw fail(
            "A transfer from this Child is already processing.",
            "TRANSFER_IN_PROGRESS",
            409,
          );
        throw e;
      } finally {
        client.release();
      }
      const r = action.request;
      let submitted = false;
      try {
        const row = await owned(user, r.accountId, n.id);
        if (
          row.core_account_id !== r.coreAccountId ||
          row.core_hd_id !== r.coreHdId ||
          !equal(n, row.public_key, r.from)
        )
          throw fail("Wallet identity changed.", "IDENTITY_MISMATCH", 409);
        await assertWalletDestination(db, user, row, r.to, (value) =>
          adapter(n).normalize(value),
        );
        await coreAccount(user, row, n);
        if (!transferProofCodec)
          throw fail(
            "Wallet transfer authorization is unavailable.",
            "WALWEL_TRANSFER_PROOF_REQUIRED",
            503,
          );
        const proof = transferProofCodec.issue({
          userId: user.id,
          actionId: id,
          authVersion: String(user.auth_version),
          mfaStep: action.mfa_step,
          networkId: n.id,
          rootId: r.coreHdId,
          accountId: r.coreAccountId,
          accountIndex: Number(r.index),
          from: r.from,
          to: r.to,
          assetId: r.assetId,
          amountAtomic: r.amountAtomic,
          feeLimitAtomic: r.estimate.feeAtomic,
          idempotencyKey: "walwel:" + id,
        });
        submitted = true;
        const response = await api(n, "/withdrawals", {
          proof,
          body: {
            accountId: r.coreAccountId,
            assetId: r.assetId,
            to: r.to,
            amount: r.amount,
            ...(adapter(n).sponsoredFees
              ? { expectedFeeSponsored: r.estimate.feeSponsored === true }
              : {}),
          },
          idempotencyKey: "walwel:" + id,
        });
        const result = withdrawalResult(action, response);
        await update(action, result.state, result.result);
        return { id, state: result.state, ...result.result };
      } catch (e) {
        const definite = [
          "CHILD_DESTINATION_RESTRICTED",
          "WITHDRAWALS_FROZEN",
          "WITHDRAWALS_DISABLED",
          "DESTINATION_NOT_APPROVED",
          "INSUFFICIENT_BALANCE",
          "WITHDRAWAL_LIMIT_EXCEEDED",
          "DAILY_USD_LIMIT_EXCEEDED",
          "NETWORK_FEE_LIMIT_EXCEEDED",
          "WALLET_WITHDRAWAL_IN_PROGRESS",
          "IDENTITY_MISMATCH",
          "TOKEN_TRANSFER_NOT_SUPPORTED",
          "WALWEL_FEE_REVIEW_REQUIRED",
          "WALWEL_TRANSFER_PROOF_REJECTED",
        ];
        const state =
          !submitted || definite.includes(e.code) ? "failed" : "under_review";
        const result = {
          networkId: n.id,
          code: e.code ?? "CORE_OUTCOME_UNKNOWN",
          idempotencyKey: "walwel:" + id,
        };
        await update(action, state, result);
        return { id, state, ...result };
      }
    },
    async action(user, id, networkId) {
      const action = await ownAction(user, id, networkId);
      if (!action.request.networkId) return solana.action(user, id);
      if (pending(action.state)) {
        if (["create_wallet", "create_account"].includes(action.kind)) {
          try {
            await progress(user, action);
          } catch {
            /* Uncertain setup never authorizes a replacement root or child. */
          }
        } else if (action.kind === "send")
          try {
            const r = await api(
              selected(action.request.networkId),
              "/withdrawals/" + encodeURIComponent("walwel:" + id),
            );
            const result = withdrawalResult(action, r);
            await update(action, result.state, result.result);
          } catch {
            /* Unknown outcomes never unlock the source or resend a transfer. */
          }
      }
      const saved = await ownAction(user, id, networkId);
      return {
        id: saved.id,
        kind: saved.kind,
        state: saved.state,
        networkId: saved.request.networkId,
        result: saved.result,
        createdAt: saved.created_at,
      };
    },
    async resumeSetup(user, id, totp, networkId) {
      const action = await ownAction(user, id, networkId);
      if (!action.request.networkId) return solana.resumeSetup(user, id, totp);
      if (!["create_wallet", "create_account"].includes(action.kind))
        throw fail("Setup request not found.", "NOT_FOUND", 404);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await current(client, user);
        await auth.consumeMfa(client, user, totp);
        if (String(action.auth_version) !== String(user.auth_version))
          throw fail(
            "This original setup requires operator review.",
            "AUTH_CHANGED",
            409,
          );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      return facade.action(user, id, networkId);
    },
    async activity(user, id, networkId) {
      const row = await owned(user, id, networkId),
        n = selectOwned(row, networkId);
      if (n.family === "solana") return solana.activity(user, id);
      const assets = await metadata(user, n),
        results = await Promise.all([
          api(n, "/deposits"),
          api(n, "/withdrawals"),
        ]);
      const incoming = (results[0].items ?? [])
        .filter(
          (r) =>
            r.account_id === row.core_account_id &&
            r.network_id === n.id &&
            String(r.tenant_id) === String(tenantId),
        )
        .map((r) => ({
          direction: "deposit",
          assetId: r.asset_id,
          amountAtomic: r.amount_atomic,
          hash: r.tx_hash,
          counterparty: r.counterparty,
          status: r.status,
          createdAt: r.created_at,
        }));
      const outgoing = (results[1].items ?? [])
        .filter(
          (r) => r.accountId === row.core_account_id && r.networkId === n.id,
        )
        .map((r) => ({
          direction: "withdrawal",
          assetId: r.assetId,
          amountAtomic: r.amountAtomic,
          hash: r.hash,
          counterparty: r.to,
          status: r.status,
          createdAt: r.createdAt,
        }));
      return {
        items: [...incoming, ...outgoing]
          .map((r) => {
            const a = assets.find((a) => a.id === r.assetId);
            return {
              ...r,
              networkId: n.id,
              symbol: a?.symbol ?? "Unknown asset",
              amount:
                a && atomic(r.amountAtomic)
                  ? formatAtomic(r.amountAtomic, a.decimals)
                  : null,
              explorerUrl: transactionLink(n.id, r.hash),
            };
          })
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      };
    },
    async reconcilePending() {
      if (reconciling || stopping) return;
      reconciling = (async () => {
        const rows = (
          await db.query(
            "SELECT a.id,a.user_id,u.auth_version FROM walwel_actions a JOIN walwel_users u ON u.id=a.user_id WHERE a.state IN('executing','under_review') AND a.request->>'networkId' IN('bsc-mainnet','ethereum-mainnet','tron-mainnet','polygon-mainnet','ton-mainnet') AND u.status='active' AND a.auth_version=u.auth_version ORDER BY a.updated_at LIMIT 10",
          )
        ).rows;
        for (const row of rows) {
          if (stopping) break;
          await facade
            .action({ id: row.user_id, auth_version: row.auth_version }, row.id)
            .catch(() => {});
          await db.query(
            "UPDATE walwel_actions SET updated_at=now() WHERE id=$1 AND user_id=$2 AND state IN('executing','under_review')",
            [row.id, row.user_id],
          );
        }
      })();
      try {
        await reconciling;
      } finally {
        reconciling = null;
      }
    },
    async stopReconciliation() {
      stopping = true;
      if (reconciling) await reconciling;
    },
  };
  return facade;
}
