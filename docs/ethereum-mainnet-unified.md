# Ethereum Mainnet shared dashboard

Ethereum and BSC use the same 16 Operations, Chain and Platform routes. Network
selection scopes every EVM query, wallet, balance, transaction, approval, token,
destination and webhook. Tenant identities and API credentials remain shared.
Ethereum uses Chain 1, ETH gas, EIP-1559 fees and Etherscan links. It never uses
BSC token contracts, BNB prices, wallet roots or withdrawal limits.

`scripts/activate-ethereum-mainnet.py COMMIT RUNTIME_SHA UI_SHA --activate`
activates the already prepared Ethereum database, Vault identity and signer.
Run with sudo from the built checkout. It needs no administrator Vault token.
The installer checks artifact hashes, the original migration checksum, exact
database roles, chain/genesis, finalized blocks, fee RPC, signer health and all
20 ERC20 contracts before enabling services. An additive USD policy migration
uses Ethereum-only grants. Existing applied migrations are never rewritten.

HD/Child creation through a live `wallets:write` Tenant API credential uses the
private automatic setup proof. Dashboard creation and outgoing transfers retain
independent second-admin review. The server continues accepted transfers and
webhook delivery automatically. No root or payment is created by deployment.

In Ethereum > Security select the tenant and save a maximum withdrawal in USD,
daily USD total, and maximum gas fee in ETH. One policy covers ETH and supported
ERC20 tokens. Saving changed limits freezes withdrawals; explicit MFA unfreeze
and an approved destination are required. No limits are copied from BSC and no
policy is enabled automatically. Gas must be held in the sending child account.
Price outages or missing fresh contract prices reject withdrawals safely.

The initial catalog is USDT, USDC, DAI, WETH, WBTC, LINK, UNI, AAVE, SHIB, PEPE,
LDO, MKR, CRV, LUSD, FXS, GRT, ENS, COMP, SUSHI and SNX. Addresses come from the
Uniswap list and are reverified on Chain 1 for deployed code and true decimals.
Custom imports use Network > Import token with fresh second-admin MFA.

Native deposit scanning covers direct ETH transfers; contract-internal ETH
transfers require a trace adapter. ERC20 deposits use canonical Transfer logs and
receipts. Ethereum credits follow finalized chain evidence, not a fixed timeout.
Rebasing, taxed and other nonstandard token behavior needs a dedicated adapter;
metadata import alone does not establish support for arbitrary token mechanics.

Tests cover all 16 shared routes for both networks, ETH/BNB gas labels, isolated
contract pricing and catalog grants, legacy MKR metadata, aggregated USD quotas,
replays, freezes, failures and real PostgreSQL concurrent reservations.
