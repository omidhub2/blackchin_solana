# Walwel

Standalone customer wallet on branch `feat/walwel-wallet`. The customer app is
`apps/walwel`; the existing operator dashboard remains `apps/wallet-web`.
No corporate API credential, admin session or signer private key is sent to a browser.

## Implemented

- Responsive mint/forest design using the supplied Walwel symbol, desktop
  navigation and mobile bottom navigation. No simulated portfolio data.
- Password + TOTP login; single-use activation token; a 12-word **account
  recovery** phrase; QR enrollment; recovery rotates the phrase and revokes
  sessions, password and old TOTP enrollment. Phrases are HMACed with a dedicated
  recovery pepper; MFA secrets use a separate AES-GCM key and per-user AAD.
- Owned HD roots and child accounts. A hot wallet uses its own HD root with one
  designated hot account and a 1 SOL per-transfer ceiling, also subject to the
  tenant policy. No arbitrary private-key import or browser key export.
- SOL balance, receiving QR/address, account history and Explorer links.
- Transfer estimate, full recipient review, fresh TOTP, exact identity-bound
  authorization, persisted idempotency and uncertain-outcome tracking.
- Requests that lost a setup response can continue the same operation. An
  ambiguous root creation is looked up by its saved owner operation ID; the
  recovery flow never issues a replacement root-create request.
- Chain adapter boundary. Only native SOL on Solana is executable today.

This is a **server-custodied** wallet. The 12 words recover account access, not
blockchain keys, and cannot restore this wallet in Trust Wallet. The service
operator and a privileged host administrator remain part of the trust model.
Email is currently an account identifier; email ownership is not verified.
PWA installation/service workers, additional chains and SPL token sending are
not implemented. Sensitive responses must never be added to a future SW cache.

## Authorization boundary

1. Browser authenticates to Walwel only, using an HttpOnly Secure host-only
   cookie, exact Origin and a session-bound CSRF token. No localStorage secrets.
2. The Walwel account service looks up the source using the session user ID.
   It consumes a new TOTP step in the same transaction that claims the operation.
3. Walwel issues a 90-second HMAC proof for tenant, HD root, account index,
   source, destination, amount, network, intent and reference. The proof key is
   available only to the account backend and independent Authority, never the
   browser or core API process.
4. The dedicated Walwel tenant still passes core freeze, limits, reservation,
   credential and idempotency checks. Only this tenant's requests with a proof
   header bypass the corporate destination allowlist. Authority verifies the
   MAC and exact transfer context before any Rust call. Other tenants retain
   the existing independent approval rules.
5. Rust remains the custody signer. Its durable intent result is saved before
   returning; core saves the signature before broadcast. A lost response stays
   under review. Reconciliation may recover a `lookup-intent` result only from
   an earlier exact, cryptographically verified Walwel sign grant. It cannot
   re-sign or rebroadcast. A missing/invalid result never permits resubmission.

The account backend is a trusted authorization service. Compromise of it or its
proof key can authorize transfers for the **dedicated Walwel tenant**. It must
not share its OS identity, database, keys or frontend origin with customers or
the operator dashboard. Do not assign corporate tenant #1 to Walwel.

## Verification

From the repository root:

```bash
node --test test/walwel-security.test.js test/authority-review.integration.test.js test/authority-collection-policy.integration.test.js test/tenant-withdrawal.service.test.js test/tenant-withdrawal-policy.service.test.js
npm run typecheck --prefix apps/walwel
npm run build --prefix apps/walwel
```

For browser verification, start the **production** Next build on loopback 3103,
then run `npm run verify:ui` in `apps/walwel`. The test uses isolated Devnet
fixtures, checks desktop/mobile overflow, actual CSP hydration, QR dialog,
transfer review and uncertain status, and saves screenshots under ignored
`test-artifacts`. It does not submit blockchain transactions.

## VPS installation sequence

For the existing unified VPS, `scripts/deploy-walwel.py ARTIFACT COMMIT SHA256`
is the initial activation path. Run it as root only after the Linux tests/build.
It validates the existing private Walwel configuration and restricted local DB,
preserves the already-generated keys, provisions one dedicated frozen tenant if
still pending, installs the proof verifier for that tenant, and activates the
integrated core plus separate Walwel services. It retains the current corporate
identity, MFA, signer/Vault keys, notification center, automatic reconciliation
and migration checksums. No core database migration or payment is submitted.
On an activation failure, corporate code/configuration are restored and Walwel
execution is closed while its issued credentials are retained for inspection.

After activation, registration, Authenticator enrollment and empty wallet
creation/receiving are available at `https://91.239.211.189:9443`. The second
administrator must configure and explicitly unfreeze **only the new Walwel
tenant** in the existing Security page before a funded withdrawal test. Corporate
tenant #1 is never assigned to Walwel. Do not reuse the initial activator for
routine updates of an already-active Walwel service.

The running VPS was inspected read-only: the corporate API, dashboard and
Authority were active on release `9239e097…`. SSH works; unattended sudo is
not available. No services or live database were changed during implementation.

1. Build on Linux as `blackchin` with `bash scripts/build-walwel-release.sh`.
   This produces one checksummed artifact containing both frontends and the
   bridge. Build/release directories contain no runtime `.env` files.
2. Back up the current core DB and custody configuration using the existing
   encrypted backup process. Core requires migrations **0001–0026** with the
   recorded checksums. Apply pending migrations using the real migrator for
   `blackchin_mainnet_v2`; never reset checksum history or point to the old DB.
3. In the operator dashboard, open **Security ? Tenant registry**, choose
   **Application type ? Walwel customer wallet**, and create the dedicated
   tenant. Activate it and manage its withdrawal limits/freeze in the same
   Security page; credentials are managed in **API credentials**. This sets
   server-controlled `application=walwel` metadata without terminal SQL.
   Alternatively, create a **new dedicated Walwel tenant**, with server-controlled metadata
   `{"application":"walwel"}`, and a server-only credential with
   `wallets:read`, `wallets:write`, `addresses:write`, `hot-wallets:manage`,
   `withdrawals:read`, `withdrawals:estimate`, `withdrawals:approve`,
   `withdrawals:submit`, `transactions:read`. Configure explicit limits. Keep
   its policy frozen during setup; corporate policies are unchanged.
4. Create a separate `walwel` PostgreSQL database and a `walwel_runtime` LOGIN
   role. As its owner, run `scripts/walwel-migrate.mjs` with a **one-time**
   `WALWEL_DATABASE_URL`, then apply `infra/walwel/runtime-grants.sql`. Runtime
   receives no DDL, role management or access to core/Authority/signer DBs.
5. As root, create `/etc/walwel` mode 0750, group `walwel-api`, and `api.env`
   mode 0600 root-owned, using `apps/walwel/.env.example`. Generate independent
   random 32-byte encryption, pepper and proof keys. Store the proof key as
   hex in `/etc/walwel/authority-proof.key`, owner `walwel-api`, mode 0600.
   Preserve these secrets in the encrypted backup system. Never paste them
   into GitHub, a build log, a browser or chat.
6. Deploy the reviewed core bridge from this artifact with the usual
   readiness/rollback procedure, including `WALWEL_TENANT_ID` on the core API.
   Existing Rust binaries and Vault root material are not replaced. This
   application requires `WALLET_SIGNING_MODE=remote`.
7. Deploy the matching `scripts/authority-server.mjs` and security modules to
   the actual Authority ExecStart location. On its database, ensure
   `authorization_mode` exists with its existing named check constraint, then
   apply `apps/walwel/server/authority-schema.sql` as the owner. This adds the
   Walwel mode/function; it does not grant API write access to approvals. Put
   a protected copy of the proof key under `/etc/blackchin-authority`, owner
   `blackchin-authority`, mode 0600. Set `WALWEL_AUTHORITY_PROOF_KEY_FILE` and
   `WALWEL_TENANT_ID` for Authority. Leave `WALWEL_AUTHORITY_ONLY` unset on a
   shared Authority; it is available for a separate Walwel-only instance.
8. Once config is complete, run:

   ```bash
   sudo bash infra/walwel/install-services.sh /absolute/path/walwel-COMMIT.tar.gz ARTIFACT_SHA256
   ```

   The installer creates only Walwel OS users and services, checks the artifact,
   fixes release traversal permissions and creates `.next/cache` with the web
   user's ownership. It never restarts corporate services or changes their
   current symlink. Walwel has its own `/opt/walwel/current` and rollback.
   API listens on loopback **3102**, web on **3103**; Nginx serves
   `https://91.239.211.189:9443` using the existing IP certificate. Open 9443 in
   the host/provider firewall if needed; keep 3102/3103 private.
9. Verify both private health endpoints, HTTPS certificate/renewal, restrictive
   secret permissions, origin/CSRF failures and authenticated ownership checks.
   Unfreeze **only** the Walwel tenant, enable `WALWEL_EXECUTION_ENABLED` and
   `WALWEL_SIGNUP_ENABLED`, and restart only `walwel-api`. Create a test account,
   save its recovery kit, enroll TOTP and create an empty wallet. Verify
   create/derive and rejection of altered proofs before any funded test.

Before public onboarding, validate backup/restore, host reboot behavior and a
small explicitly approved Mainnet transfer with the deployed Rust/Vault build.
Do not treat local mocked-core tests as a live custody or broadcast test.

Different HTTPS ports give separate browser origins, but cookies are scoped by
host, not port. The IP-only deployment therefore shares the trusted host with
the operator site. A dedicated customer hostname is preferable before exposing
the service broadly. Recovery revokes account sessions; it does not cancel a
transaction that the user already confirmed and the signer accepted.

## Operational limits

HD accounts display their real zero-based derivation index: Child 0, Child 1,
and so on, consistently in wallet lists, sending, receiving and activity.
The Overview balance selector can show all wallets, one HD root's total, or a
single child. Unknown balances remain unavailable rather than becoming zero.

For UI-only updates, build with `scripts/build-walwel-web-release.sh` and apply
with `sudo python3 scripts/update-walwel-web.py ARTIFACT COMMIT SHA256`. The
artifact omits dependencies; the updater requires unchanged backend sources,
schema and dependency lockfiles, reuses installed read-only files via hard links,
creates a separate writable Next cache and restarts only `walwel-web`. It replaces
overlaid files rather than writing through shared links, and restores the previous
UI release if readiness fails. Core services, policy, keys and API are unchanged.
The build requires at least 768 MiB available space and deployment 256 MiB.

Maximum five roots and 50 accounts per HD root in this version. Setup is
serialized per user; a pending setup needs recovery/review before another
creation. Transfers reserve one in-flight request per source. A setup result
missing before a core root exists requires operator inspection; it is not
silently replaced. The initial transfer fee ceiling is 5,000 lamports at
Authority, consistent with the existing simple native SOL signer. A higher
network fee is rejected rather than silently increasing authorization.

Use the existing secure monitoring and encrypted backup infrastructure for the
new user DB and its MFA/recovery encryption material. Browser/API responses are
`no-store`; server logs omit request bodies, passwords, recovery words, MFA
secrets and credentials. Rate-limit counters must be retained for their active
window; expired sessions/counters can be removed by a scheduled maintenance job.
