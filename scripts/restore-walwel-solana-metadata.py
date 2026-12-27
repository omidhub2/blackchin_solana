#!/usr/bin/env python3
"""Restore public core metadata only from matching Walwel and private signer records."""
import argparse
import datetime
import json
import os
from pathlib import Path
import re
import shlex
import time
import urllib.error
import subprocess
import urllib.request

CORE = 'blackchin_core_local'
SIGNER = 'blackchin_signer_mainnet'
TENANT = '2'

def command(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)

def sql(database, statement):
    return command('/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-qAt',
        '-v', 'ON_ERROR_STOP=1', '-d', database, input=statement,
        text=True, capture_output=True).stdout.strip()

def query(database, statement):
    return json.loads(sql(database, 'BEGIN READ ONLY; '+statement+'; ROLLBACK;') or 'null')

def literal(value):
    return "'" + str(value).replace("'", "''") + "'"

def checked_plan(roots, accounts, private_roots, children):
    if not roots or len({str(r['core_hd_id']) for r in roots}) != len(roots):
        raise RuntimeError('Missing or ambiguous Walwel roots.')
    for root in roots:
        identity = str(root['core_hd_id'])
        if not re.fullmatch('[1-9][0-9]*', identity) or root['state'] != 'active':
            raise RuntimeError('Only existing active Solana roots can be recovered.')
        proof = [r for r in private_roots if str(r['wallet_id']) == identity]
        if len(proof) != 1 or str(proof[0]['tenant_id']) != TENANT or proof[0]['network'] != 'mainnet-beta' or not proof[0]['active']:
            raise RuntimeError('Signer root ownership or lifecycle mismatch.')
        local = [a for a in accounts if a['root_id'] == root['id']]
        private = [a for a in children if str(a['wallet_id']) == identity]
        expected = {(int(a['account_index']), a['public_key']) for a in local}
        actual = {(int(a['account_index']), a['public_key']) for a in private}
        if not local or len(expected) != len(local) or expected != actual:
            raise RuntimeError('Public addresses or complete Child allocation differ.')
        if any(str(a['tenant_id']) != TENANT or not a['active'] for a in private):
            raise RuntimeError('Signer Child ownership or lifecycle mismatch.')
        if any(a['kind'] not in ('hot', 'hd_child') for a in local):
            raise RuntimeError('Unsupported account kind.')
        if any(a['kind'] == 'hot' for a in local) and (len(local) != 1 or int(local[0]['account_index']) != 0):
            raise RuntimeError('Hot wallet must retain its single Child 0.')
    return roots, accounts

def snapshot():
    roots = query('walwel', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT id::text,core_hd_id,label,state FROM walwel_roots
      WHERE chain='solana' AND network='mainnet-beta' ORDER BY created_at) r""")
    accounts = query('walwel', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT a.root_id::text,a.public_key,a.account_index,a.kind FROM walwel_accounts a
      JOIN walwel_roots r ON r.id=a.root_id AND r.user_id=a.user_id
      WHERE a.chain='solana' AND a.network='mainnet-beta' ORDER BY a.created_at) r""")
    ids = ','.join(literal(r['core_hd_id']) for r in roots) or "''"
    private_roots = query(SIGNER, """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT tenant_id,wallet_id,network,active FROM signer_roots WHERE wallet_id IN (""" + ids + """)) r""")
    children = query(SIGNER, """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT tenant_id,wallet_id,account_index,public_key,active FROM signer_children
      WHERE wallet_id IN (""" + ids + """)) r""")
    tenant = query(CORE, """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT id FROM tenants WHERE id=2 AND tenant_code='walwel-mainnet' AND status='active') r""")
    if len(tenant) != 1:
        raise RuntimeError('Expected active Walwel tenant identity.')
    return checked_plan(roots, accounts, private_roots, children)

def restore_sql(roots, accounts):
    statements = ["BEGIN; SET LOCAL lock_timeout='10s';",
      'LOCK TABLE hd_wallets,wallet_accounts,hot_wallets IN SHARE ROW EXCLUSIVE MODE;']
    for root in roots:
        root_id = str(root['core_hd_id'])
        local = [a for a in accounts if a['root_id'] == root['id']]
        next_index = max(int(a['account_index']) for a in local) + 1
        owner, label = literal(root['id']), literal(root['label'] or 'Recovered wallet')
        template = literal("m/44'/501'/{account}'/0'")
        statements.append(f"""INSERT INTO hd_wallets(id,tenant_id,owner_id,label,network,
          derivation_scheme,derivation_path_template,custody_provider,status,next_account_index)
          VALUES({root_id},2,{owner},{label},'mainnet-beta','solana-bip44',{template},
          'rust-remote','active',{next_index}) ON CONFLICT(id) DO NOTHING;
          DO $verify$ BEGIN IF NOT EXISTS(SELECT 1 FROM hd_wallets WHERE id={root_id}
          AND tenant_id=2 AND owner_id={owner} AND network='mainnet-beta'
          AND custody_provider='rust-remote' AND status='active'
          AND derivation_scheme='solana-bip44' AND derivation_path_template={template})
          THEN RAISE EXCEPTION 'Conflicting core root metadata'; END IF; END $verify$;
          UPDATE hd_wallets SET next_account_index=GREATEST(next_account_index,{next_index}) WHERE id={root_id};""")
        for account in local:
            index = int(account['account_index'])
            address = literal(account['public_key'])
            path = literal(f"m/44'/501'/{index}'/0'")
            statements.append(f"""INSERT INTO wallet_accounts(tenant_id,hd_wallet_id,public_key,
              account_index,derivation_path,wallet_type,network,status)
              VALUES(2,{root_id},{address},{index},{path},'hd_child','mainnet-beta','active')
              ON CONFLICT(public_key) DO NOTHING;
              DO $verify$ BEGIN IF NOT EXISTS(SELECT 1 FROM wallet_accounts WHERE public_key={address}
              AND tenant_id=2 AND hd_wallet_id={root_id} AND account_index={index}
              AND network='mainnet-beta' AND derivation_path={path} AND status='active')
              THEN RAISE EXCEPTION 'Conflicting core Child metadata'; END IF; END $verify$;""")
            if account['kind'] == 'hot':
                statements.append(f"""INSERT INTO hot_wallets(tenant_id,hd_wallet_id,wallet_account_id,
                  public_key,network,label,status,signing_enabled,max_single_lamports,freeze_reason,frozen_at)
                  SELECT 2,{root_id},id,{address},'mainnet-beta',{label},'frozen',false,0,
                  'Restored public metadata: review original hot wallet limits before enabling withdrawals',now()
                  FROM wallet_accounts WHERE tenant_id=2 AND public_key={address}
                  ON CONFLICT(tenant_id,public_key) DO NOTHING;""")
    statements.append('COMMIT;')
    return '\n'.join(statements)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo.')
    roots, accounts = snapshot()
    print(json.dumps({'rootsVerified':len(roots),'accountsVerified':len(accounts),
      'tenantId':TENANT,'apply':args.apply,
      'hotWalletsRequireLimitReview':sum(a['kind']=='hot' for a in accounts)}), flush=True)
    if not args.apply:
        return
    active = [unit for unit in ('walwel-api','blackchin-api')
      if subprocess.run(['systemctl','is-active','--quiet',unit]).returncode == 0]
    backup = Path('/var/backups/blackchin') / ('walwel-solana-metadata-' +
        datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    backup.mkdir(mode=0o700,parents=True,exist_ok=False)
    try:
        if active:
            command('systemctl','stop',*active,timeout=120)
        roots, accounts = snapshot()
        fd = os.open(backup/'core-before.dump',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as stream:
            command('/usr/sbin/runuser','-u','postgres','--','pg_dump','-Fc','-d',CORE,stdout=stream)
        sql(CORE,restore_sql(roots, accounts))
    finally:
        if active:
            command('systemctl','start',*active,timeout=120)
    print('Public Solana wallet metadata restored. Backup: '+str(backup), flush=True)
    for _ in range(45):
        try:
            with urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=3) as response:
                if json.load(response).get('ready'):
                    break
        except OSError:
            pass
        time.sleep(1)
    else:
        raise RuntimeError('Metadata committed, but core readiness still needs inspection.')
    settings = {}
    for line in Path('/etc/walwel/api.env').read_text(encoding='utf-8').splitlines():
        parts = shlex.split(line,comments=True)
        if len(parts)==1 and '=' in parts[0]:
            name,value = parts[0].split('=',1)
            settings[name] = value
    base = settings.get('WALWEL_CORE_URL','')
    key = settings.get('WALWEL_CORE_API_KEY','')
    if not re.fullmatch(r'http://127[.]0[.]0[.]1:[0-9]+/api/v1/tenant',base) or not key:
        raise RuntimeError('Metadata committed. Expected local Walwel core client configuration.')
    verified = 0
    for account in accounts:
        request = urllib.request.Request(base+'/wallets/'+account['public_key']+'/balance',
            headers={'X-API-Key':key,'Accept':'application/json'})
        try:
            with urllib.request.urlopen(request,timeout=20) as response:
                balance = json.load(response)
            if balance.get('network')!='mainnet-beta' or balance.get('publicKey')!=account['public_key'] or not re.fullmatch('[0-9]+',str(balance.get('lamports',''))):
                raise ValueError('Balance identity mismatch')
            verified += 1
        except (OSError,ValueError):
            print(json.dumps({'check':'balance','address':account['public_key'],'ok':False}),flush=True)
    print(json.dumps({'check':'native_balances','verified':verified,'total':len(accounts)}),flush=True)
    print('Hot wallet registrations require review of limits and unfreeze in Security.')
    print('Refresh Solana in Walwel. No payment submitted.')

if __name__ == '__main__':
    main()
