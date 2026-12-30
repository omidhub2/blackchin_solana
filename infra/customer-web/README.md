# Independent Exchange architecture

The former deployment using wallet authentication is superseded. Do not activate older staged packages.

Exchange uses its own PostgreSQL database, runtime role, encryption/recovery secrets, /api/exchange endpoints and __Host-exchange-session cookie. Wallet keeps its existing database, /api/walwel endpoints and __Host-walwel-session cookie. Reusing authentication implementation does not share database storage or sessions.

The local database walwel_exchange_local is already separate from the VPS wallet database. Its historical table names reflect reused code. Local account services now use ports 3152 and 3154, exposing only /api/exchange. Users must sign in again after changing cookie namespace.

Production must provision the independent Exchange account backend on loopback port 3152 before activating updated customer surfaces. The updated installer checks that endpoint and refuses activation if unavailable. It does not provision the production backend or database.

Financial communication must go from the Exchange backend directly to the core with a protected tenant API credential. The Exchange database owns customer-to-Child mappings, its ledger, reservations, orders and trades. The browser never receives the core credential. No direct access to the wallet database is involved.

Existing wallet accounts are not automatically Exchange accounts. No production users, databases or custody keys have been copied, deleted or migrated. The currently active VPS release still requires replacement after the independent backend is provisioned.
