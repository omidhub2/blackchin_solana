# Polygon PoS Mainnet

Network ID `polygon-mainnet`, chain ID `137`, native gas asset `POL` (18 decimals).
This is Polygon PoS, not Polygon zkEVM. No Polygon testnet is installed.

The corporate dashboard uses the same Operations, Chain, Platform and Security
components as BNB/Ethereum, including dark mode, HD/Child labels, token import,
USD policies, private second-administrator MFA, transaction history and webhooks.
Balances, requests, destinations and query caches are scoped by network and tenant.
The standalone Walwel client is not changed by this corporate-core deployment.

## Runtime and custody

- Three independent PostgreSQL databases, six restricted roles and a separate
  Vault Transit key/AppRole/Agent. The signer cannot read policy databases; the
  reviewer cannot read the signer database or encrypted roots.
- Loopback API `3240`, signer `3242`, Authority `3243`. The worker has no public
  listener. Existing authenticated core routes expose the API.
- The existing tenant credential can create an HD root/Child with `wallets:write`;
  authorization is checked again by the worker/Authority. Transfers and dashboard
  custody setup retain private review. No existing policy is copied or unfrozen.
- One USD policy covers POL and all enabled tokens for a tenant on Polygon.
  Token transfers pay gas in POL in the same sending Child. Missing or stale USD
  prices fail closed.
- EIP1559 gas comes from the live network. Scanner finality uses both the
  configured confirmation depth and Polygon's `finalized` milestone height.
  Direct native deposits and verified ERC20 logs/receipts are supported; internal
  native transfers from contracts need a separately verified trace adapter.

The curated catalog contains 20 ERC20 contracts plus native POL. Native USDC and
bridged USDC.e are distinct. USDT's pinned on-chain symbol is USDT0; QUICK uses
the new contract. Contracts/metadata/log support are checked on Mainnet before
any catalog change. Existing disable decisions and custody evidence are retained.
Sources: [Uniswap token list](https://tokens.uniswap.org),
[new QUICK contract](https://blog.quickswap.exchange/posts/new-quick-is-listing-on-binance),
[Polygon finality](https://docs.polygon.technology/pos/concepts/finality/finality).

## Deployment

Build as the existing unprivileged VPS account from a clean reviewed commit:

```bash
bash scripts/build-evm-release.sh
python3 scripts/build-dashboard-ui.py
```

Then pass the exact commit and both printed SHA256 values:

```bash
sudo python3 scripts/deploy-polygon-mainnet.py COMMIT EVM_SHA256 UI_SHA256 --activate
```

Enter the Vault administrator token only in the hidden VPS terminal prompt.
The deployer verifies artifact hashes, pinned genesis and the exact existing
public core/private source before provisioning. It preserves current Solana,
BNB, Ethereum, TRON adapters and private identity storage. Failed activation
restores registry/configuration/service overrides and stops Polygon API/worker;
new keys, databases and audit evidence remain for inspection. Preparation phases
are recorded root-only; a partial phase never overwrites keys or guesses state.
Reusing a completed phase requires the same artifact identity. No HD root,
address or payment is created by deployment.

The optional core profile-draft migration `0031` extends planning metadata only.
The Polygon deployer uses its isolated EVM schema and does not change the existing
core database or rewrite applied migrations.

After activation, select **Polygon** in the top network selector. Configure the
tenant's USD policy and approved destinations in **Security**, using the existing
second administrator. Create a fresh Polygon HD root/Child before receiving.

If the initial `917ffc7` activation rolled back despite healthy workers, update
the deployment scripts and run `sudo python3 scripts/resume-polygon-mainnet.py
--activate`. This fixes the readiness probe's core-module path and reuses the
original artifacts and completed signer preparation; it never provisions keys
or requests a Vault token. Any existing scanner cursor must match its exact
canonical finalized block. The cursor is retained, and scanning continues from
the next block. Wallet/transaction evidence prevents this empty-network resume.

Tenant requests use the established interface:

```text
GET  /api/v1/tenant/networks/polygon-mainnet/health
GET  /api/v1/tenant/networks/polygon-mainnet/assets
POST /api/v1/tenant/networks/polygon-mainnet/hd-wallets
POST /api/v1/tenant/networks/polygon-mainnet/hd-wallets/:rootId/accounts
POST /api/v1/tenant/networks/polygon-mainnet/withdrawals/estimate
POST /api/v1/tenant/networks/polygon-mainnet/withdrawals
GET  /api/v1/tenant/networks/polygon-mainnet/withdrawals/:key
X-API-Key: existing tenant credential
```

Use the same REST request bodies as BNB/Ethereum, with Polygon account and
asset IDs. Preserve idempotency keys through status checks/retries. Signing and
broadcast continue on the server after approval; clients do not resume signing.

The initial public RPC is paced to respect rate limits. Sustained production
traffic should use a provisioned Polygon RPC endpoint; readiness/errors must be
monitored before sending funds.
