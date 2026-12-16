# BSC Mainnet token catalog

The initial catalog contains USDT (Binance Pegged), USDC (Binance Pegged), BTCB,
Binance Pegged ETH, WBNB and CAKE. Contracts and 18 decimals were matched against
the official PancakeSwap extended token list on 2026-12-16:
https://tokens.pancakeswap.finance/pancakeswap-extended.json

The catalog is restricted to chain 56; these are not Ethereum contract addresses.
BNB remains the native gas asset. No swaps, wrapping, staking, arbitrary token
contracts or nonstandard transfer accounting are introduced. Pegged assets are
distinct from their underlying assets on other chains.

`scripts/enable-bsc-token-catalog.py ARTIFACT COMMIT SHA256 --activate` runs as
root, using the existing restricted private reviewer database role for asset
registration. It verifies all six deployed contracts and decimals, records their
code hashes, and tests log support before changing configuration. Registration
is one database transaction. A conflict rejects the whole catalog.

The existing primary RPC and pinned genesis verification are retained. The BSC
worker uses an additional log-only HTTPS RPC. Every single-block log query checks
its chain ID and compares the exact block number/hash with the primary RPC;
the scanner then verifies matching canonical transaction receipts. No signing
or broadcasting request is routed to the log-only provider. RPC disagreement
halts scanning without advancing the cursor, rather than silently losing events.

Only the BSC Mainnet worker is restarted. The helper backs up its configuration
and override, preserves native BNB and withdrawal policy, verifies a fresh scanner
success, and restores prior configuration/asset enablement if activation fails.
Rollback retains newly registered assets disabled and preserves audit/deposit
history. Re-running verifies an already installed artifact before using it.

Asset selectors and the tenant `/assets` endpoint read the same asset registry.
The API and wallet software must still request the selected token's asset ID.
Historical transfers before the saved scanner cursor are not backfilled by this
installation. Mainnet withdrawals remain disabled; enabling tokens does not
enable transfers or alter independent approvals. Walwel integration is separate.
