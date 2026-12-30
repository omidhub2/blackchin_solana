# Customer website and Exchange on the existing VPS

The source copied from the VS Code `front_walwel` project is in `apps/site-web`. Exchange is in `apps/exchange-web`.

These surfaces share the existing Walwel HTTPS origin and account service:

- Existing wallet remains `/` on `https://91.239.211.189:9443`.
- Customer website is `/site`.
- Exchange is `/exchange`.
- Login and registration continue through the existing `/api/walwel` route. No Origin header is rewritten. Signup must already be enabled by the operator.
- Operator dashboard on port 443 is unchanged.

Build source on Linux with `bash infra/customer-web/build.sh`. That script bakes production paths into both applications and copies the assets required by Next.js standalone output. It does not start services or import any local accounts, encryption material, MFA seeds or tenant credentials.

Builds are staged under `/home/blackchin/customer-web-YYYYMMDD-HHMMSS`. Verify them with `bash infra/customer-web/probe.sh`, then activate with:

```bash
sudo python3 infra/customer-web/activate.py /home/blackchin/customer-web-YYYYMMDD-HHMMSS
```

Activation installs the already-built release under `/opt/walwel-customer-web`, creates dedicated restricted web service users, starts two loopback listeners, and extends only the existing Walwel nginx server. It backs up the previous routes and service units and restores them if health checks fail. Check HTTPS output before announcing activation.

Staging verification on 2026-12-30 completed successfully for `customer-web-20261230-142548`. Both Linux builds passed. Temporary HTTP probes verified the site, Exchange, static bundle prefixes, site logo and existing anonymous account-session endpoint with signup enabled. The temporary services were stopped after the checks. Activation requires the VPS operator's sudo password and was still pending at the time of staging. No production account or payment was created by these checks.

The connected Exchange has wallet account UI and informational markets. Matching, Toman banking and execution of exchange orders are not implemented. Do not enable simulated order handling for real funds.
