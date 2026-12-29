# Shared Walwel account integration

The default application now authenticates through `/api/walwel/auth/session` and `/auth/login`. It has no seeded balances or simulated MFA. Wallet ownership, tenant selection, CSRF, MFA replay protection and signing remain enforced by the existing Walwel API. No tenant API key belongs in the browser or frontend environment.

Deploy Exchange at `/exchange` on the **same HTTPS origin and port as Walwel**, with the existing `/api/walwel/` route preserved. The API validates the exact Origin and uses a host-only HttpOnly cookie. A different hostname or port needs a separate reviewed authentication design. Do not rewrite Origin to defeat that validation.

Build on the VPS from the repository root:

```bash
cd apps/exchange-web
npm ci
EXCHANGE_BASE_PATH=/exchange WALWEL_API_URL=http://127.0.0.1:3102 npm run build
EXCHANGE_BASE_PATH=/exchange WALWEL_API_URL=http://127.0.0.1:3102 npm start
```

Run the start command under a dedicated systemd identity and keep port 3110 bound to loopback. Add this location inside the existing Walwel TLS server, preserving the path:

```nginx
location ^~ /exchange {
    proxy_pass http://127.0.0.1:3110;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Validate `nginx -t` before reloading. Deploy the modified Walwel web application as well for the registration return path. Registration, recovery-kit activation and Authenticator enrollment continue on Walwel. After activation, `?next=/exchange` returns to Exchange. Only that fixed local destination is accepted.

Configure `front_walwel` at build time:

```dotenv
NEXT_PUBLIC_EXCHANGE_URL=https://YOUR-WALWEL-ORIGIN/exchange
NEXT_PUBLIC_WALWEL_URL=https://YOUR-WALWEL-ORIGIN/
```

Use the actual wallet HTTPS origin, including port if required. No database or credential provisioning is performed by Exchange. Creating a Child uses the selected user's existing root ID, requires their Authenticator, and polls the original action. The frontend does not create a new HD automatically.

Wallet balances and deposits use the existing custody API. Toman balances, bank deposits, KYC decisions, exchange order execution, matching and a double-entry exchange ledger are **not implemented by the wallet core**. Market data is informational and order submission is disabled in the connected UI until those backend services exist. The previous preview source remains exported for reference and is not routed to customers.

Before production acceptance, verify on the actual server with two separate users that login works, each sees only their own accounts, a Child appears under the correct existing HD, and deposit/withdrawal status follows the network. No live wallet or payment was created during local verification.
