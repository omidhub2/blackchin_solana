# Independent withdrawal approval and signing evidence

The wallet API cannot insert independent signing approvals. The review service
runs under `blackchin-authority-review`, with its own password hashes, TOTP
secrets, sessions and peer PostgreSQL role. Its HTTPS origin must differ from
the operator dashboard (the example uses port 8443). Do not proxy it through
the wallet API, share its credential files, or grant its role to API roles.

## Deployment on the existing VPS

1. Apply application migration **0026** to `blackchin_mainnet_v2` as the
   migrator; existing migrations must not be edited. This adds workflow
   columns and a stage history trigger. Old ambiguous rows remain processing.
2. Create the OS user `blackchin-authority-review` with no shell and no home.
   Apply `nitro/signer-server/authority-review-schema.sql` **once** to the local
   `blackchin_authority_mainnet` as its owner. It creates the peer database
   role and grants only review-specific privileges. This is not a Neon schema.
3. Run `sudo python3 scripts/configure-authority-reviewers.py` on the VPS.
   Each of the two administrators enters their own new password and scans
   their own Authenticator QR. The script verifies enrollment and refuses to
   overwrite an existing reviewer file. These credentials differ from the
   existing wallet dashboard accounts; matching usernames are fine.
4. Make `/etc/blackchin-authority-review` owned by
   `blackchin-authority-review:blackchin-authority-review`, mode 0700, and its
   files mode 0600. Create `database.json` in it:

   ```json
   {"host":"/var/run/postgresql","database":"blackchin_authority_mainnet","user":"blackchin-authority-review"}
   ```

   Create `review.env` in the same directory:

   ```env
   AUTHORITY_REVIEW_DATABASE_CONFIG_FILE=/etc/blackchin-authority-review/database.json
   AUTHORITY_REVIEW_USERS_FILE=/etc/blackchin-authority-review/users.json
   AUTHORITY_REVIEW_ORIGIN=https://91.239.211.189:8443
   ```

5. Install the supplied systemd review service. Copy the Nginx example as a
   new enabled site, check `nginx -t`, and permit HTTPS port 8443 in the host
   and provider firewall. Keep API, signer, database and review port 3002 private.
6. Add `AUTHORITY_REVIEW_ENABLED=true` to the existing **Authority service's**
   environment. Add
   `AUTHORITY_REVIEW_PUBLIC_URL=https://91.239.211.189:8443/authority-review/`
   to `/etc/blackchin-production/api.env`. The queue defaults to a maximum
   fee of 5000 lamports. It never interprets zero as unlimited.
7. Deploy the release (ensure directories are traversable by service users
   and `.next/cache` exists), then restart Authority, API and web in a
   scheduled maintenance window. Start/enable the review service. Authority
   must execute this release's `scripts/authority-server.mjs`; inspect its
   existing ExecStart because older installations use `/opt/blackchin/app`.
   Do not leave Authority running old code while enabling the queue.
8. Verify Mainnet preflight and normal API readiness, both reviewer logins,
   refusal to approve twice as the same user, and persisted reviewer audit.
   Receiving a request or approving it is not evidence of a chain transaction.

## Operator flow

The first withdrawal submission validates tenant ownership, allowlisted
destination, policy limits and the one-time tenant approval. Before Rust is
called, it saves public signing context. If independent approval is absent,
Authority validates the transfer structure and durably queues its business
identity. The API returns `requiresAuthorityApproval: true`, with
`workflowStage: awaiting_authority`. It does **not** invoke Rust or broadcast.

Open **Withdrawals → Independent Authority review**. Administrator 1 reviews
and records approval; administrator 2 signs in separately and confirms the
same immutable source, destination, tenant, child, amount, intent and fee cap.
Either may reject. The review expires after 15 minutes; the issued approval
expires within five minutes. Login requires password and TOTP, with persistent
TOTP replay prevention. Review actions and reviewer identities are audited.

After final approval, submit the **same** withdrawal payload with the **same**
idempotency key and the **same** tenant API credential. Only an explicit
`awaiting_authority` row may resume, and it is claimed atomically. Other
processing rows cannot resume. The tenant approval must still be unexpired;
use `expiresInSeconds: 900` when creating it if administrators need time.
Current policy freeze, destination, limits and wallet lifecycle are checked
again. The original quota reservation is not counted twice. The API prepares
a fresh blockhash; Authority binds the exact message only at consumption
and independently checks genesis, blockhash validity and current fee.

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

The panel queues and issues permissions; it never signs or submits transfers.
Resuming requires the tenant client to post the original request; approval
alone does not automatically send funds. Mainnet deployment and funded
transfer verification must still be performed on the VPS. Unit and embedded
PostgreSQL tests do not establish VPS isolation, firewall or restore behavior.
