# Independent Exchange integration

The previous shared-Walwel-account deployment instructions are superseded. Exchange owns its own account database, session cookie, ledger and customer mappings. Use /api/exchange for login and registration, and a dedicated protected backend credential for direct core API communication. Do not point Exchange at the wallet account database or route Exchange login to /api/walwel.

See ../../infra/customer-web/README.md for the corrected deployment boundary. Production isolation and direct core integration still need deployment. Local account isolation is active; custody is disconnected.
