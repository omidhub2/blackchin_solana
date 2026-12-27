#!/usr/bin/env python3
"""Read only local Solana wallet metadata. Never reads custody secrets."""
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

accounts = query('walwel', """SELECT coalesce(json_agg(r),'[]') FROM (
 SELECT a.public_key,a.account_index,a.kind,a.network,r.core_hd_id,r.state
 FROM walwel_accounts a JOIN walwel_roots r ON a.root_id=r.id AND a.user_id=r.user_id
 WHERE a.chain='solana' ORDER BY a.created_at LIMIT 50) r""")
print(json.dumps({'check':'walwel_solana_accounts','accounts':accounts}))
columns = query('blackchin_core_local', """SELECT coalesce(json_agg(r),'[]') FROM (
 SELECT table_name,column_name FROM information_schema.columns
 WHERE table_schema='public' AND table_name IN ('hd_wallets','wallet_accounts')
 ORDER BY table_name,ordinal_position) r""")
print(json.dumps({'check':'core_metadata_columns','columns':columns}))
for row in accounts:
    address = row['public_key']
    if not isinstance(address,str) or not address.isalnum():
        raise SystemExit('Unexpected address format')
    matches = query('blackchin_core_local', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT public_key,hd_wallet_id,tenant_id,account_index,status,network
      FROM wallet_accounts WHERE public_key='""" + address + """') r""")
    print(json.dumps({'check':'core_account_match','address':address,'matches':matches}))
print('Read-only checks finished. No data changed.')
