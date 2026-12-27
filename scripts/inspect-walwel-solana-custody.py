#!/usr/bin/env python3
"""Read only public wallet mappings and signer lifecycle flags for recovery planning."""
import json
import os
import subprocess

if os.geteuid() != 0:
    raise SystemExit('Run with sudo.')

def query(database, statement):
    result = subprocess.run(
        ['/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-qAt',
         '-v', 'ON_ERROR_STOP=1', '-d', database],
        input='BEGIN READ ONLY; '+statement+'; ROLLBACK;',
        text=True, capture_output=True, check=True
    )
    return json.loads(result.stdout.strip() or 'null')

roots = query('walwel', """SELECT coalesce(json_agg(r),'[]') FROM (
 SELECT id,core_hd_id,state FROM walwel_roots
 WHERE chain='solana' AND network='mainnet-beta' ORDER BY created_at) r""")
for root in roots:
    wallet_id = str(root['core_hd_id'])
    if not wallet_id.isascii() or not wallet_id.isdecimal():
        raise SystemExit('Unexpected root identity')
    local = query('walwel', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT public_key,account_index,kind FROM walwel_accounts
      WHERE root_id='""" + str(root['id']).replace("'", "''") + """' ORDER BY account_index) r""")
    private = query('blackchin_signer_mainnet', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT tenant_id,wallet_id,network,active,lifecycle_version FROM signer_roots
      WHERE wallet_id='""" + wallet_id + """') r""")
    children = query('blackchin_signer_mainnet', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT tenant_id,wallet_id,account_index,public_key,active,lifecycle_version
      FROM signer_children WHERE wallet_id='""" + wallet_id + """' ORDER BY tenant_id,account_index) r""")
    candidates = [r for r in private if r['network']=='mainnet-beta']
    matched = len(candidates)==1 and all(
        any(str(c['tenant_id'])==str(candidates[0]['tenant_id'])
            and int(c['account_index'])==int(a['account_index'])
            and c['public_key']==a['public_key'] for c in children)
        for a in local
    )
    print(json.dumps({'coreHdId':wallet_id,'walwelState':root['state'],
        'signerRoots':private,'signerChildren':children,
        'walwelAccountCount':len(local),'allAddressesMatchSigner':matched}))
tenants = query('blackchin_core_local', """SELECT coalesce(json_agg(r),'[]') FROM (
 SELECT id,tenant_code,status FROM tenants ORDER BY id) r""")
print(json.dumps({'check':'local_tenant_registry','tenants':tenants}))
print('Custody mapping inspection finished. No private key, seed or encrypted envelope read. No data changed.')
