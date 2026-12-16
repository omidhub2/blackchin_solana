#!/usr/bin/env python3
"""Activate BSC transfer services after the verified token/import deployment.

Does not submit a payment, approve a destination or unfreeze a tenant policy.
"""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import time
import fcntl

COMMIT='fbb9f6ae8f3432bdf918d2bc193bb6247f44037e'
RUNTIME_SHA='3f59ff7f02562e3bdf4f43dabae0ec783c1063d0e1aee8b236a4c1097a7bdc48'
UI_SHA='81abcd0ea0040d818b112e21ac571bf5701dbd4221a1a63731388661061879cf'
ROOT=Path('/etc/blackchin-evm/bsc_mainnet')
UNITS=['blackchin-evm-worker@bsc_mainnet','blackchin-evm-api@bsc_mainnet']

def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)
def pending():
    # Enabling a worker must never execute an earlier queued payment implicitly.
    result=run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_bsc_mainnet','-c',
      "SELECT count(*) FROM evm_withdrawals WHERE status NOT IN ('confirmed','failed','rejected')",capture_output=True,text=True)
    if result.stdout.strip()!='0':raise RuntimeError('Existing nonterminal withdrawals require inspection before activation; no payment resumed.')

def main(args):
    if not args.activate:
        print('Plan: install verified 20-token/import release, check there are no queued payments, enable BSC API/worker withdrawals, verify readiness. No payment or policy approval.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run --activate with sudo. No Vault token required.')
    lock=os.open('/run/lock/blackchin-bsc-transfer-activation.lock',os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600) if not Path('/run/lock/blackchin-bsc-transfer-activation.lock').exists() else os.open('/run/lock/blackchin-bsc-transfer-activation.lock',os.O_WRONLY|os.O_NOFOLLOW)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe activation lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    pending()
    scripts=Path(__file__).resolve().parent
    helpers=runpy.run_path(str(scripts/'activate-bsc-mainnet-receive.py'))
    protected,replace,probe=[helpers[key] for key in ('protected','replace','probe')]
    initial={name:json.loads(protected(ROOT/(name+'.json'))[0]) for name in ('api','worker')}
    runtime=Path('/opt/blackchin-evm/releases')/COMMIT
    if all(row.get('withdrawalsEnabled') is True for row in initial.values()):
        health=probe(runtime)
        if health.get('withdrawalsEnabled') is True and health.get('executionReady') is True:
            print('BSC Mainnet transfer services already active. No payment submitted.');return
        raise RuntimeError('Transfer flags already enabled but services are not ready; inspect without repeating deployment.')
    if any(row.get('withdrawalsEnabled') is not False for row in initial.values()):raise RuntimeError('Mixed transfer configuration preserved for inspection.')
    run('python3',str(scripts/'deploy-bsc-token-import.py'),COMMIT,RUNTIME_SHA,UI_SHA,'--activate')
    saved={ROOT/(name+'.json'):protected(ROOT/(name+'.json')) for name in ('api','worker')}
    candidates={}
    for path,(data,stat) in saved.items():
        config=json.loads(data)
        if config['networkId']!='bsc-mainnet' or config['withdrawalsEnabled'] is not False or config['database']['database']!='blackchin_evm_bsc_mainnet':raise RuntimeError('Receive-only BSC configuration required.')
        config['withdrawalsEnabled']=True;candidates[path]=(json.dumps(config,indent=2)+'\n').encode()
    backup=Path('/var/backups/blackchin')/('bsc-transfers-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()))
    backup.mkdir(mode=0o700,parents=True)
    for path,(data,_) in saved.items():
        fd=os.open(backup/path.name,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    run('systemctl','stop',*UNITS,timeout=60)
    try:
        pending()
        for path,data in candidates.items():replace(path,data,saved[path][1])
        run('systemctl','start',*UNITS,timeout=60)
        for _ in range(30):
            try:
                health=probe(runtime)
                if health.get('withdrawalsEnabled') is True and health.get('executionReady') is True:break
            except Exception:pass
            time.sleep(2)
        else:raise RuntimeError('Withdrawal worker/API did not become ready.')
        run('systemctl','is-active','--quiet',*UNITS,'blackchin-api','blackchin-web')
        print('BSC Mainnet transfer services ready. No payment submitted.')
        print('Configure/unfreeze the selected asset policy and approve the recipient using existing second-admin MFA in Security.')
        print('FLOKI/BabyDoge outgoing transfers remain blocked pending a transfer-tax adapter.')
    except BaseException:
        run('systemctl','stop',*UNITS,timeout=60)
        for path,(data,stat) in saved.items():replace(path,data,stat)
        run('systemctl','start',*UNITS,timeout=60)
        print('Transfer activation failed; receive-only configuration restored. Policies and audit history preserved.')
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--activate',action='store_true');args=parser.parse_args()
    try:main(args)
    except subprocess.CalledProcessError:raise SystemExit('Activation stopped by a failed validation/service check. No secrets printed.') from None
    except Exception as error:raise SystemExit('Activation stopped: '+str(error)) from None
