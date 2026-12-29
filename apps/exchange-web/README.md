# Walwel Exchange — client preview

Standalone Next.js demo. No RPC, banking, custody, authentication, or exchange backend is connected. The sample user and all simulated transactions reset on reload. Only language and theme persist. Never enter real credentials or send funds.

From this directory with Node 24:

```sh
npm ci
npm run dev
# http://127.0.0.1:3110
```

For verification run npm test, npm run typecheck and npm run build. Start npm start with the dev server stopped. In a second terminal run npx playwright install chromium and npm run verify:ui.

Use DEMO for both setup and action confirmation. The simulated first crypto deposit assigns a non-address ID per network in memory. Bank and withdrawal previews never move funds. Sample spot orders use 8-decimal fixed-point units, 0.1% simulated fee, rounding TMN fees up to the nearest rial. Crossing orders fill at the sample market rate. Resting orders reserve funds until cancelled. Charts, trends, depth, supported pairs and price data are fixtures.

Before production, provision an isolated exchange tenant, an authenticated server API with mandatory single-use MFA bound to action details, verified identity and bank ownership, atomic child allocation unique by tenant/user/network excluding treasury index 0, real asset metadata, independent deposit finality and reconciliation, double-entry ledger, liquidity and matching, limits, monitoring and audit. Do not reuse the demo reducer as a ledger. No real user secrets or tenant keys belong in the client.

Brand and network graphics come from the sibling Walwel app. Chart renderer is TradingView Lightweight Charts™ © 2026 TradingView, Inc. (Apache 2.0).
