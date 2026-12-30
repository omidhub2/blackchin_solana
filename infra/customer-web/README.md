# Independent Exchange with existing core HD roots

Exchange stores users, sessions and user-to-Child mappings in blackchin_exchange. Wallet keeps its own database. Reused authentication source has its own Exchange cookie and API namespace; it never reads wallet user rows.

Exchange uses a new dedicated tenant API credential for the existing wallet tenant ID. Deployment reads that tenant ID from protected configuration, issues an audited credential through the core repository, and stores it only in /etc/blackchin-exchange/api.json. No wallet API key, seed or user account is copied.

Exchange does not expose HD creation. Only a configured active HD in the existing tenant can supply a Child. Each customer gets at most one mapped Child per network. Core assigns the index. Uncertain responses are held without another POST or an index guess. SQL constraints prevent assigning the same core Child to two customers.

prepare-exchange.py creates the independent database, restricted runtime role and encrypted-MFA configuration. It verifies the core tenant API, selects roots only when exactly one eligible root exists, and starts the account API on loopback port 3152. Multiple roots require an explicit operator choice. No HD is created to resolve ambiguity.

deploy-exchange.py runs that preparation and then activates /site, /exchange and /api/exchange on the existing HTTPS customer origin. It preserves the wallet root and operator dashboard routes. No local test users or wallet accounts are migrated.

Withdrawals, exchange matching, Toman banking and order execution are not activated by this deployment. Customer registration/MFA and existing-HD Child allocation are the implemented scope. No payment or Child is submitted as a deployment health check.
