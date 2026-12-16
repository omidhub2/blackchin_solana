# BSC Mainnet token catalog

The catalog contains 20 BSC tokens: USDT, USDC, FDUSD, WBNB, BTCB, ETH, CAKE,
TWT, XVS, FLOKI, BabyDoge, DOGE, XRP, ADA, SOL, LINK, DOT, LTC, BCH and AVAX.
Contracts and per-token decimals were matched against
the official PancakeSwap extended token list on 2026-12-16:
https://tokens.pancakeswap.finance/pancakeswap-extended.json

The catalog is restricted to chain 56; these are not Ethereum contract addresses.
BNB remains the native gas asset. No swaps, wrapping, staking, arbitrary token
contracts or nonstandard transfer accounting are introduced. Pegged assets are
distinct from their underlying assets on other chains.

`scripts/enable-bsc-token-catalog.py ARTIFACT COMMIT SHA256 --activate` runs as
root, using the existing restricted private reviewer database role for asset
registration. It verifies all 20 deployed contracts and decimals, records their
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
installation. FLOKI and BabyDoge require a transfer-tax adapter and outgoing
transfers are explicitly rejected before constructing a transaction. Deposit
events reflect Transfer logs; reflection/rebase balance changes without transfer
logs are not credited as ordinary deposits. Mainnet withdrawals remain disabled; enabling tokens does not
enable transfers or alter independent approvals. Walwel integration is separate.

## Custom token import

The Network page has asset search, Import token and Manage token. Security also
links to import. Only the existing designated second administrator can inspect
and save imports. Inspection reads the contract name, symbol, decimals and code
hash from the selected chain. Changing the contract invalidates the preview.
Saving requires fresh MFA, rechecks metadata/code identity, and tests canonical
deposit-log support before enabling. Disabled registration is allowed if logs
are unavailable. Importing metadata is not an authenticity or tokenomics audit.

`scripts/deploy-bsc-token-import.py COMMIT RUNTIME_SHA UI_SHA --activate` combines
the catalog with the private token-import backend and UI. It pins the BSC API to
the verified EVM runtime and updates only five EVM modules in a hard-linked copy
of the private identity runtime. Existing MFA/password/session storage is
preserved. The core current link, Solana API, databases, keys and withdrawal
policy are unchanged. Service overrides and private registry are backed up and
restored if backend activation fails; UI deployment has its own rollback. If UI
activation fails after a successful catalog activation, the token backend stays
active and the command can be re-run to resume.
