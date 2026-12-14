# Unified dashboard approval and signing evidence

The existing dashboard accounts, passwords and Authenticator enrollment are
reused. Operators sign in once at the usual HTTPS dashboard. **Independent
approvals** lists signing requests on that dashboard; only the designated
second administrator sees decision controls. That same administrator manages
wallet policies, lifecycle actions, tenant status, API credentials and sweeper
settings. Direct forged HTTP requests receive 403 as well.

Destination registration and requesting reactivation remain available to the
first administrator: activation must be performed by a different administrator.
Reactivation returns a destination to pending and never approves it.

## Identity and Authority boundary

A separate loopback service runs as `blackchin-authority-review` on port 3002.
Nginx routes only `/api/v1/dashboard/auth/` and
`/api/v1/dashboard/independent-approvals/` directly to it. The core API never
proxies approval decisions or writes Authority grants.

During controlled offline migration, the existing password hashes and MFA
seeds move to the local private identity database. Seeds are decrypted only
inside the root bootstrap and re-encrypted with a fresh key unavailable to the
core API. Existing password hashes are preserved. The API-readable original
credential fields become provider markers, and all old sessions are revoked.
No new human accounts, passwords, QR codes or Authenticator enrollments are
created. Operators sign in again after activation.

Canonical sessions also live in private storage. A dedicated random transport
token lets the core API **validate** opaque sessions over `/internal/session`;
it cannot create them. The main database reader role can read only public
account metadata from a view. It cannot read password hashes, MFA envelopes or
legacy sessions. Account disablement and role/email mismatches invalidate
access immediately. Login and review decisions consume the same private TOTP
counter atomically, preventing cross-flow replay. The private health check
verifies actual private enrollment and both active administrators.

This boundary does not protect against VPS root access or compromise of a
user's authenticated browser. Keep all backend ports bound to loopback and
retain the existing HTTPS and service isolation.

## Rollout status

Deployment is paused while the Authority review login is integrated with the
existing dashboard administrator identities. Do not enroll duplicate reviewer
accounts or activate the older separate-login package. Withdrawal-policy writes
now require the designated second dashboard administrator; unified reviewer
authentication is still pending.

## Previous separate-login deployment procedure (not the current rollout)

Build the reviewed **core-only** branch on Linux with
`scripts/build-production-release.sh`. Verify the artifact SHA-256 and embedded
`DEPLOYED_COMMIT`, extract as root under the existing production releases
folder, and give service users read/traverse access. The logical installation
remains `/opt/blackchin-production/current`; previous releases are preserved
for rollback. Do not activate the older separate-login release `672acbc`.

The existing host prerequisites are the prepared local review and collection
schemas, signer public-registry column grants, the reviewer OS user and its
mode-0600 peer database configuration, and Authority's private public-registry
configuration. The API role must still have no access to encrypted signer
roots or signer results. Vault and its keys remain unchanged.

From the verified root-owned new release:

```bash
sudo python3 scripts/deploy-unified-core.py
sudo python3 scripts/deploy-unified-core.py --activate
```

The first command checks prerequisites without stopping services. Activation
asks for the **existing second administrator's email** and a hidden one-time
**direct migrator URL** targeting `blackchin_mainnet_v2` with
`sslmode=verify-full`. The runtime API URL uses a restricted control role and
cannot perform this privileged credential migration. The migrator URL is never stored in API runtime configuration or printed. Never paste it into chat.

To retain the migrator connection for future maintenance, run this once from
the verified release:

```bash
sudo python3 scripts/store-migrator-credentials.py
```

Paste the full URL at the hidden prompt. It is stored as
`MIGRATOR_DATABASE_URL` in `/etc/blackchin-production/migrator.env`, owned by
`root:root` with mode `0600`. The API cannot read that file, and no systemd
runtime unit includes it as an EnvironmentFile. Activation reads it
explicitly as root. The API's restricted DATABASE_URL remains unchanged.
The loader rejects symlinks, non-root ownership, broad permissions, duplicate
entries, pooled connections, wrong roles/databases and unverified TLS modes.
If the file does not exist, the original hidden interactive prompt remains
available. A malformed or accessible file stops activation rather than falling
back silently. Use sudoedit for a later credential rotation; do not source
this privileged file into a runtime shell.

Before stopping services, activation validates the migrator connection, existing
second administrator, MFA decryptability and migration checksums. Invalid input
therefore leaves the current services running and can be corrected immediately.

Activation then creates a root-only backup under
`/var/backups/blackchin/unified-dashboard-identity`, stops wallet services,
resolves the known old unsigned reservation only after proving no signer
intent exists, applies migrations 0026/0027, transfers identity storage, and
installs the private service, Nginx locations and systemd drop-ins. It creates
the web cache with the actual `blackchin-web` account ownership. Authority's
ExecStart points to the same new core release. Vault stays running.

It starts and verifies private identity, signer, Authority, API and dashboard,
runs authenticated Mainnet preflight including private identity checks, tests
HTTPS and rejects public access to the internal bridge. No transaction is
signed or broadcast by deployment. Use a persistent `tmux` terminal for this
interactive maintenance step so an SSH interruption does not interrupt it.

If activation fails, the script stops new services, restores original
credentials with replay counters preserved and old sessions revoked, restores
Nginx/drop-ins and the prior release, then restarts the original services.
If restoration itself fails, services stay stopped for inspection. Backups,
new private keys, additive migration history and financial audit evidence are
preserved. **Do not rerun bootstrap or delete private keys to bypass an error.**
The script refuses existing rollout state; inspect and recover first.

For manual offline credential restoration, stop all wallet services and invoke
`scripts/restore-dashboard-identities.mjs` as root with the one-time migrator
URL in `REVIEW_SETUP_MIGRATOR_URL`. Restore the previous Nginx/drop-ins and
release before restarting. Never restore credentials while either identity
provider is serving requests.

## Resuming the prepared identity import after a failed role bootstrap

Neon requires the password value rather than a client-generated SCRAM verifier.
The bootstrap now binds the generated service password into a transaction-local
setting and executes fixed server-side role DDL. The client SQL text contains
no password literal. The bootstrap requires top-level statement statistics and
statement logging disabled, suppresses error-parameter logging for the
transaction, and sanitizes nested error context. Actual password storage is
performed by Postgres/Neon. No service-role memberships or broad grants are
added. See https://neon.com/docs/manage/roles#manage-roles-with-sql.

For the known failure after importing private users but before promoting the
pending configuration, use the reviewed new release with:

```bash
sudo python3 scripts/deploy-unified-core.py --resume
sudo python3 scripts/deploy-unified-core.py --resume --activate
```

Resume first verifies the original backup, restored release/Nginx, pending
files and selected administrator. It decrypts the original and already-imported
MFA records to prove they represent the same identities, checks password hashes
and pinned metadata, and rejects changed/partial/promoted state or a private
store that has already served sessions. It reuses the original pending reader
password, private MFA key and bridge token. It does not recreate private tables,
import accounts again or replace the existing backup. TOTP replay counters are
merged using the greatest value, including codes used with the restored legacy
login. The main-database handoff remains transactional and failure rolls back
to the original dashboard. Console errors identify the stage and error code
without printing credentials.

## Validation

Run `npm run test:authority-review`, the dashboard/withdrawal/deposit/migration
regression tests, and the dashboard typecheck/build. The browser contract test
`node apps/wallet-web/scripts/check-unified-approvals.mjs` uses a local production
build on port 3101 and intercepted API fixtures: it sends no real withdrawal.
It checks first/second administrator visibility, CSRF and expiry submission,
Mainnet labeling, and mobile overflow. It uses Microsoft Edge on Windows.
Migration 0027 must first be exercised on an isolated database branch; do not
rewrite checksums of existing migrations.

## Transfers exempt from second-administrator approval

Child 0 is the designated collection address of **each** HD root; it is still
a child key, not the HD root secret or a universal address across roots.

| Source | Destination | Second administrator |
|---|---|---|
| Child 1, 2, ... | Child 0 of the same tenant, root and network | Not required |
| Child 0 | Any other child or independent wallet | Required |
| Any nonzero child | Another nonzero child | Required |
| Any child | Child 0 of another HD root or tenant | Required |
| Any child | An independent or unregistered address | Required |

The Authority proves the exemption using the public signer registry. It does
not trust client labels, an `isMother` field, or a client-supplied exception.
The source must match its registered tenant/root/index/address, its root and
both children must be active, and the destination must be that root's actual
index-0 public key on the same network. Tenant wallet ownership,
freeze, amount limits, available balance and RPC fee/genesis checks still
apply. The registered same-root Child 0 does not need separate manual
allowlist activation for collection: the API verifies the complete ownership
and index relationship in its tenant data, and Authority independently
verifies it again in the public signer registry. Every other destination
still requires active manual allowlisting. The auto-issued grant
allows only a canonical native SOL transfer, is durably recorded as
`authorization_mode=collection`, and binds the exact message on consumption.
A forged collection-labelled row cannot bypass registry verification.
`lookup-intent` recovery continues to require the second administrator.

## Operator flow

The first withdrawal submission validates tenant ownership, allowlisted
destination, policy limits and the one-time tenant approval. Before Rust is
called, it saves public signing context. If independent approval is absent,
Authority validates the transfer structure and durably queues its business
identity. The API returns `requiresAuthorityApproval: true`, with
`workflowStage: awaiting_authority`. It does **not** invoke Rust or broadcast.

Open **Independent approvals** from the dashboard menu. The list contains
withdrawals awaiting independent approval. Only the designated second
administrator can approve or reject on this dashboard page, using a fresh
code from the same Authenticator used for dashboard login. Other accounts can view requests but have no decision
controls, and forged HTTP decisions receive 403.

The second administrator chooses the signing permission's expiration directly
in the request card. The chosen time must be 30 seconds to 15 minutes in the
future and within the queue deadline. It is stored with both the grant and
the audit event. It cannot revive an expired request or extend the original
tenant approval. The request deadline remains 15 minutes. Login requires
password and TOTP with persistent replay prevention.

Native SOL recipient funding is validated before new tenant/dashboard approval
issuance, withdrawal estimation, and a new withdrawal reservation. The product
floor is **0.001 SOL** (1,000,000 lamports) for the resulting recipient balance;
this is not a hard-coded network rent value. A zero-balance recipient therefore
needs at least 0.001 SOL. With 0.0009 SOL already present, a transfer of 0.0001 SOL
passes. Once the balance is at least 0.001 SOL, smaller deposits are allowed.
A depleted account must meet the floor again regardless of its prior history.

A rejected request returns HTTP 400, `RECIPIENT_INITIAL_FUNDING_REQUIRED`, an
English message and public `details`: destination address, current balance,
minimum resulting recipient balance and minimum transfer, each in lamports/SOL.
The client should display `minimumTransferSol` rather than guess a fixed amount.
No new reservation, consumed approval, Authority review or signer call occurs.
Recipient-balance RPC failures fail closed with HTTP 503 and
`RECIPIENT_BALANCE_UNAVAILABLE`; RPC URLs and provider details are never returned.
Completed idempotency replays retain their original result without querying the
recipient again. The server rechecks recipient funding when continuing an
unsigned pending request after administrator approval. This change does not
resolve or resubmit earlier signed requests awaiting reconciliation.

Tenant and dashboard approval issuance now default to **900 seconds** (15
minutes); explicit shorter expiry remains supported. Replaying an old approval
never extends its original deadline. The review card defaults to the remaining
queue deadline, capped at 15 minutes.

A tenant makes one withdrawal POST. A pending independent approval returns
**HTTP 202**, `status: processing`, `workflowStage: awaiting_authority` and a null
signature, and `serverManaged: true` when the worker is configured. The client can close immediately. The server owns continuation,
signing, broadcast and finality reconciliation; a second POST is not required.
GET `/api/v1/tenant/withdrawals/{idempotencyKey}` reports its progress. Approval
is permission to sign, not evidence of broadcast or final confirmation.

The existing withdrawal reconciliation worker also processes a durable pending
Authority queue, at intervals capped at 10 seconds while remote signing and
signed tenant execution are configured. API restarts rediscover the saved rows;
no in-memory callback or browser session is needed. This uses the existing
worker's cluster advisory lock, health checks and shutdown lifecycle. Mainnet
requires `WITHDRAWAL_RECONCILIATION_ENABLED=true`. Batches rotate by row ID so
pending approvals do not starve later requests.

Discovery requires the original tenant and credential to be active, the submit
scope present, an unexpired approved/consumed tenant approval, and an explicit
unsigned `awaiting_authority` row. Execution uses a freshly signed tenant context
and the restricted tenant pool. It cannot insert a replacement reservation.
A database compare-and-set elects one sender even if a legacy client races the
worker. Current policy freeze, destination, limits, hot-wallet and HD lifecycle
checks apply again; the original quota reservation is not counted twice. The
credential and worker ownership are checked again before Rust invocation.
The API prepares a fresh blockhash; Authority independently checks the exact
message, network genesis and current fee. Rejection and expiry stop execution.
Signed or ambiguous outcomes leave this queue and remain owned by reconciliation;
they are never automatically sent again by continuation.

The Python client explicitly requests 900 seconds, submits once and exits after
HTTP 202. It never resubmits a pending, signed, failed or uncertain payment.
Offline tests cover these boundaries:

```bash
python -m unittest discover -s test -p tenant_withdrawal_client_test.py
node --test test/authority-withdrawal-continuation.test.js test/tenant-withdrawal.service.test.js test/tenant-withdrawal.api.test.js
```

This update uses existing tables and grants: no new application migration,
identity bootstrap, MFA enrollment or key rotation is required. Deploy the
release and restart the API, dashboard and review services using the normal
release switch; do not rerun initial identity migration helpers.
`scripts/update-unified-release.sh ARTIFACT COMMIT SHA256` performs the
root-owned release/cache preparation, read-only preflight, service switch and
readiness checks, with code rollback on failure. It does not load migrator
credentials or change identities. Review-only
standalone service users must restart that service to load the new card text.

Rust stores the nonce and result durably before returning a signature. The
API stores the signature before broadcast. Workflow history is visible in
the Withdrawals table and tenant GET response. Stages include `reserved`,
`authorizing`, `awaiting_authority`, `signing`, `signed`, `submitted`,
`completed`, `authorization_rejected`, `authority_unavailable`,
`preparation_failed` and `reconciliation_required`. Existing `status` values
remain `processing`, `completed`, `failed` for compatible idempotency locking.

An explicit pre-signer failure ends as failed with a safe public error code;
it is not a lost signer result. After Rust might have been called, errors
retain the reservation and enter reconciliation. A pending human review is
excluded from signature recovery. An expired or revoked tenant approval is
failed by a conditional reconciliation update only while the row still
proves that Rust was never called. A resume racing this update cannot sign. Never change an ambiguous processing row
to failed merely because the network balance is unchanged.

## Existing stuck withdrawal

This release does not automatically reclassify old processing rows. The
original `withdrawal-20261209-001` needs an operator-controlled resolution:
stop API, Authority and Rust signer, independently establish that no signer
intent/result exists, invalidate any matching outstanding signing approval,
and only then fail the unsigned reservation. The supplied
`scripts/resolve-unsigned-withdrawal.mjs` enforces all four services stopped,
checks signer absence, invalidates matching grants, refuses still-live
capabilities, and writes `verified_unsigned` with stage history. Run it as
root with the existing API env, tenant, withdrawal key and explicit
`RESOLVE-UNSIGNED` argument. It never starts services or creates a transfer.
For example, after all four services are fully stopped:

```sh
sudo node --env-file=/etc/blackchin-production/api.env \
  scripts/resolve-unsigned-withdrawal.mjs 1 withdrawal-20261209-001 RESOLVE-UNSIGNED
```

Do not delete it or reuse a key
with changed transfer details. A signed result must instead be recovered
through the existing `lookup-intent` workflow and reconciled against RPC.

## Boundaries

The panel queues and issues permissions; the server continuation worker resumes
the exact reserved request after approval. The client does not need to post it
again. Mainnet deployment and funded transfer verification must still be performed on the VPS. Unit and embedded
PostgreSQL tests do not establish VPS isolation, firewall or restore behavior.

### Operator resolution of an expired signed transfer

`scripts/resolve-expired-signed-withdrawal.mjs TENANT KEY --check-only` is read-only.
`--resolve-expired` rechecks the evidence and atomically closes only the exact
processing reservation as failed with `SIGNED_TRANSACTION_EXPIRED_NOT_FOUND`.
The operator command remains available; automatic reconciliation uses the same
evidence checks. An absent signature alone never proves failure.

The resolver verifies the saved signature against the exact native transfer,
excludes durable-nonce and multi-instruction messages, requires an expired tenant
approval and no existing ledger record, and checks two distinct HTTPS RPC hosts
for canonical Mainnet identity, full history, no confirmed/finalized transaction,
no signature status, and an invalid original blockhash. Both finalized chain
heads must be at least 30 seconds past the later of creation and the last saved
signed-state update. This age is eligibility, not a forced unlock deadline. Unavailable,
stale or incomplete evidence stops resolution.

Apply locks the source wallet and original row, then saves the terminal status,
workflow history, reconciliation evidence, operator activity and failure outbox
event in one transaction. The signature, signing context and original quota
history are preserved. A repeat invocation is idempotent. No signer, Authority,
new withdrawal, migration or broadcast is invoked.

Migration 0028 replaces the old unconditional signed-failure ban with an
immutable-evidence requirement. Both finalized failure and expiry resolution
insert their matching evidence before the guarded status UPDATE, in the same
transaction. Ordinary tenant lifecycle updates do not gain access to global
reconciliation tables. Identity, signature and completed-response immutability
remain enforced. Existing migrations and checksums are unchanged.

For the verified tenant-1 request-003 incident,
`sudo python3 scripts/apply-expired-withdrawal-fix.py ARTIFACT COMMIT SHA256`
verifies/stages the release, performs read-only expiry checks, loads the existing
root-only migrator configuration into a short-lived migration child, permits only
pending version 0028, switches the verified code release and runs the audited
resolver. It never sends a replacement withdrawal or grants migrator privileges
to the API. Failure stops rather than bypassing a database trigger.

The dashboard event stream now ends during Fastify preClose, so an open SSE
connection cannot indefinitely block shutdown of the updated API. A live HTTP
stream shutdown test covers this lifecycle.

### Automatic results and verified webhook demo

Migration 0029 permits automatic signed-expiry resolution with the same immutable
evidence even while the original tenant approval is still live. The signature
and message remain unchanged and the failed key cannot authorize a replacement
transfer. Two independent HTTPS RPC origins must both prove the original
blockhash invalid and the signature absent from their complete histories.
Use `WITHDRAWAL_SECONDARY_RPC_URL` to select the second archive; the default is
`https://api.mainnet-beta.solana.com`. An unavailable or incomplete archive keeps
the reservation pending, with a status notification. There is no rebroadcast.

The combined continuation/reconciliation worker checks at most every five
seconds. Remote preparation still in `reserved` or `authorizing` after 30 seconds
is closed using a conditional update that prevents a late signer invocation.
An ambiguous Rust call uses a read-only `lookup-intent` capability, bound to the
exact previously approved message and verified stored Authority signature. This
recovery cannot sign another message and needs no new financial approval.

With server-managed execution, a submitted but uncertain transfer returns HTTP
202 with `statusUrl`, `terminal:false`, `reservationReleased:false`, and
`nextCheckAfterSeconds:5`. GET of that URL is read-only. Terminal outcomes return
`terminal:true` and `reservationReleased:true`. A pending result may last longer
than 30 seconds if the network cannot establish a safe outcome. Clients must not
submit a new key to retry an uncertain transfer.

`withdrawal.confirmed`, `withdrawal.failed`, and pending `transaction.under_review`
notifications are saved in the outbox in the same transaction as their associated
state change. Reconciliation notification IDs are deterministic for deduplication.
Delivery is at least once; receivers must deduplicate by event ID.

On the existing unified VPS, run the root helper
`scripts/apply-automatic-withdrawals.py ARTIFACT COMMIT SHA256`. It verifies the
artifact, permits only pending migrations 0028/0029 using the root-only migrator
file, installs the separate receiver identity, and updates the existing services.
It registers the tenant-1 demonstration endpoint
`https://91.239.211.189/webhooks/demo/withdrawals`, generates/reuses its signing
secret without displaying it, and tests actual signed HTTPS delivery through
the normal outbox worker. It submits no new payment. Previously authorized work
continues after activation. Close old dashboard tabs for the first update from
a release predating the SSE shutdown fix.

The receiver binds only to loopback port 3044; Nginx exposes POST delivery only.
It verifies HMAC/timestamp, saves and fsyncs private receipts, and deduplicates
across restarts. Reading receipts requires a distinct bearer token and is exposed
to the browser only through authenticated dashboard routes. The receiver has no
database or signer credentials. At `/webhook-demo`, click **Enable browser
notifications**, then **Send test notification**. Browser alerts require permission
and an open page; saved receipts remain available after closing the page.

The current delivery worker selects one active endpoint per tenant/event. Disable
the demo endpoint when switching tenant 1 to a company's receiver; this demo does
not add delivery fan-out or background Web Push.

The notification page provides a per-browser enable/disable toggle with a
two-second confirmation toast. Blocking notification permission in the browser
is reported explicitly; the site cannot revoke or bypass browser permission.
Disabling browser alerts does not disable webhook delivery.

Administrators can select a tenant and save a public HTTPS receiver URL on the
same page. Selection atomically disables that tenant's other receivers, activates
the chosen receiver for all event types and saves an audit record. Existing
receiver secrets are preserved; a new receiver's generated signing secret is
shown once for installation in the receiving server. The test button targets
the selected tenant. External deliveries appear at that receiver; the VPS
receipt list continues to show only verified receipts delivered to the VPS.

### Dashboard notification center

Navigation badges and the header bell share one notification provider. Independent
approval counts come directly from the authenticated private Authority queue,
refresh every five seconds and exclude expired or decided requests. Reading an
update never clears a pending approval or grants permission to review it. The
decision controls still belong exclusively to the designated second administrator.

The core projects unread operational updates from the existing outbox and
activity tables. A deposit's detection, confirmation and credit stages share one
notification per tenant/address/signature. Aggregate counts include all matching
updates in the last seven days; the panel displays the latest 50. Menu links open
the relevant page and mark that category read; the bell provides an explicit
Mark updates read button. Read cursors are scoped to the dashboard account and
saved in this browser, including synchronization across its open tabs. They are
separate from the SSE replay cursor. No database migration is required.

SSE changes trigger refreshes, with ten-second polling for core updates as a
fallback. Pending Authority decisions refresh immediately after a decision in
the current tab. An unavailable source displays a warning instead of claiming
that the queue is empty. The popover supports keyboard dismissal, focus return,
screen-reader count summaries and narrow screens.
