# Local accounts

The landing popup at `http://localhost:3200/` and Exchange at `http://localhost:3110/` share a real PostgreSQL database named `walwel_exchange_local`. This is a separate local database. Existing VPS users are not copied or synchronized. Use `localhost` consistently for both interfaces so the host-only cookie is shared.

The container `walwel-exchange-local-db` runs PostgreSQL 16, binds only to `127.0.0.1:5434`, and stores data in the persistent Docker volume `walwel_exchange_local_pgdata`. Keep the volume when restarting Docker.

From the repository root, start the account service:

```powershell
docker start walwel-exchange-local-db
node scripts/start-exchange-local-auth.mjs
```

The account service binds port 3152 for the landing origin and port 3154 for the Exchange origin. Each accepts only its exact configured Origin. Both use the same users, encrypted MFA secrets, rate limits, audit records and HttpOnly sessions. No Origin is rewritten to bypass authentication checks.

Local generated credentials and encryption material live under the git-ignored `build/exchange-local/`. Back up that folder together with the database. Do not publish it. Do not delete `auth.json` while retaining the database, since it is needed to decrypt enrolled MFA secrets.

Exchange `.env.local` uses `EXCHANGE_API_URL=http://127.0.0.1:3154`. The landing application proxies `/api/exchange` to loopback port 3152. Run each application's existing build/start commands after restarting the account service.

Registration creates the user, displays the recovery phrase once, requires confirmation that it was saved, and then opens Exchange for Authenticator enrollment. Subsequent login uses email, password and a fresh Authenticator code. No SMS service is used.

This process supports **local account persistence only**. Custody API calls fail explicitly. It does not import tenant credentials, create Mainnet addresses, sign transactions, or attach these local accounts to the VPS wallet engine. Configure the reviewed production integration separately before accepting deposits.
