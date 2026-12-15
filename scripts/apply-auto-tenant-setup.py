#!/usr/bin/env python3
"""Enable automatic Tenant API wallet setup for BSC Mainnet only."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import shutil
import secrets
import subprocess
import time
import urllib.request

REVIEW=Path('/etc/blackchin-evm/review.json')
FOLDER=Path('/etc/blackchin-evm/bsc_mainnet')
API=FOLDER/'api.json'
API_DROP=Path('/etc/systemd/system/blackchin-evm-api@bsc_mainnet.service.d/10-pinned-runtime.conf')
REVIEW_DROP=Path('/etc/systemd/system/blackchin-dashboard-authority-review.service.d/96-auto-tenant-setup.conf')
PRIVATE='blackchin-dashboard-authority-review.service'
API_UNIT='blackchin-evm-api@bsc_mainnet.service'


def run(*args,**kwargs):
    return subprocess.run(args,cwd='/',check=True,**kwargs)


def deploy(args):
    if os.geteuid()!=0:raise SystemExit('Run --activate with sudo. No Root Token required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):raise RuntimeError('Exact artifact identity required.')
    lock=os.open('/run/lock/blackchin-auto-tenant-setup.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    helpers=runpy.run_path(str(Path(__file__).with_name('activate-bsc-mainnet-receive.py')))
    protected,replace,probe=[helpers[name] for name in ('protected','replace','probe')]
    saved={path:protected(path) for path in (REVIEW,API)}
    if API_DROP.is_symlink() or API_DROP.stat().st_uid!=0 or API_DROP.stat().st_mode&0o022:raise RuntimeError('Unsafe service override.')
    saved[API_DROP]=(API_DROP.read_bytes(),API_DROP.stat())
    registry=json.loads(saved[REVIEW][0]);api=json.loads(saved[API][0])
    entries=[row for row in registry['networks'] if row['networkId']=='bsc-mainnet']
    if len(entries)!=1 or entries[0].get('autoTenantSetup') or api.get('autoTenantSetup') or api['withdrawalsEnabled'] is not False or api['executionEnabled'] is not True:raise RuntimeError('Expected active receive-only Mainnet without automatic setup.')
    authorization=FOLDER/'review/authorization.key'
    proof_paths=[FOLDER/'api/setup-proof.key',FOLDER/'review/setup-proof.key']
    target=Path('/opt/blackchin-production/releases')/args.commit
    if any(path.exists() or path.is_symlink() for path in (authorization,REVIEW_DROP,target,*proof_paths)):raise RuntimeError('Existing setup deployment preserved; inspect before retrying.')
    key=protected(FOLDER/'worker/authorization.key')[0]
    if not re.fullmatch(rb'[a-f0-9]{64}\n?',key):raise RuntimeError('Invalid authorization transport key.')
    for unit in (PRIVATE,API_UNIT,'blackchin-api','blackchin-web','blackchin-evm-worker@bsc_mainnet','blackchin-evm-signer@bsc_mainnet'):
        run('systemctl','is-active','--quiet',unit)
    previous=Path('/opt/blackchin-production/current').resolve(strict=True)
    if previous.parent!=Path('/opt/blackchin-production/releases'):raise RuntimeError('Unexpected current core release.')
    cwd=run('systemctl','show',PRIVATE,'-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()
    if Path(cwd).resolve()!=previous:raise RuntimeError('Private identity service has an unexpected working directory.')
    runtime=helpers['install'](Path(args.artifact),args.commit,args.sha256)
    for filename in ('authority.mjs','review.mjs','security.mjs'):
        if filename!='security.mjs' and 'authorizeSetup' not in (runtime/'services/evm'/filename).read_text():raise RuntimeError('Automatic setup implementation is missing.')
    if (runtime/'services/evm/package-lock.json').read_bytes()!=(previous/'services/evm/package-lock.json').read_bytes():raise RuntimeError('EVM dependency lock mismatch.')
    # Copy existing immutable release through hard links. Replace ONLY three EVM files;
    # old release inodes and all Solana/identity/migration sources stay unchanged.
    with __import__('tempfile').TemporaryDirectory(prefix='.auto-setup-',dir=target.parent) as temporary:
        staged=Path(temporary)/'release'
        shutil.copytree(previous,staged,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
        for filename in ('authority.mjs','review.mjs','security.mjs'):
            destination=staged/'services/evm'/filename
            new=destination.with_name(filename+'.replace')
            shutil.copyfile(runtime/'services/evm'/filename,new);new.chmod(0o644);new.replace(destination)
        for name,value in [('DEPLOYED_COMMIT',args.commit+'\n'),('AUTO_TENANT_SETUP_BASE',str(previous)+'\n')]:
            path=staged/name
            temporary_file=path.with_name(name+'.replace')
            temporary_file.write_text(value);temporary_file.chmod(0o644);temporary_file.replace(path)
        staged.chmod(0o755);staged.rename(target)
    backup=Path('/var/backups/blackchin')/('auto-tenant-setup-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime()))
    backup.mkdir(mode=0o700,parents=True)
    for index,(path,(data,_)) in enumerate(saved.items()):
        fd=os.open(backup/(str(index)+'-'+path.name),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    try:
        account=pwd.getpwnam('blackchin-authority-review')
        fd=os.open(authorization,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o640)
        with os.fdopen(fd,'wb') as stream:stream.write(key)
        os.chown(authorization,0,account.pw_gid)
        proof_key=(secrets.token_hex(32)+'\n').encode()
        for path,group in zip(proof_paths,('evm_bsc_mainnet_api','blackchin-authority-review')):
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o640)
            with os.fdopen(fd,'wb') as stream:stream.write(proof_key)
            os.chown(path,0,pwd.getpwnam(group).pw_gid)
        entries[0].update(autoTenantSetup=True,authorizationKeyFile=str(authorization),setupProofKeyFile=str(proof_paths[1]))
        replace(REVIEW,(json.dumps(registry,indent=2)+'\n').encode(),saved[REVIEW][1])
        api.update(autoTenantSetup=True,setupProofKeyFile=str(proof_paths[0]))
        replace(API,(json.dumps(api,indent=2)+'\n').encode(),saved[API][1])
        replace(API_DROP,('[Service]\nWorkingDirectory='+str(runtime)+'\n').encode(),saved[API_DROP][1])
        REVIEW_DROP.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
        fd=os.open(REVIEW_DROP,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
        with os.fdopen(fd,'w') as stream:stream.write('[Service]\nWorkingDirectory='+str(target)+'\n')
        run('systemctl','daemon-reload');run('systemctl','restart',PRIVATE,API_UNIT,timeout=60)
        for unit,expected in ((PRIVATE,target),(API_UNIT,runtime)):
            actual=run('systemctl','show',unit,'-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()
            if Path(actual).resolve()!=expected:raise RuntimeError('Service runtime override was not applied.')
        for _ in range(25):
            try:
                health=probe(runtime)
                if probe(runtime,True).get('ready') is True and health.get('executionReady') is True and health.get('withdrawalsEnabled') is False:break
            except Exception:pass
            time.sleep(2)
        else:raise RuntimeError('Authority/API readiness failed.')
        for url in ('http://127.0.0.1:3000/health/ready','https://91.239.211.189/login'):
            with urllib.request.urlopen(url,timeout=10) as response:
                if response.status!=200:raise RuntimeError('Existing core readiness failed.')
        print('BSC Mainnet Tenant API HD/Child setup now uses automatic credential authorization.')
        print('Live wallets:write authorization and private signer capabilities are enforced; automatic setup is audited.')
        print('Transfers and dashboard wallet creation retain independent review. Mainnet withdrawals remain disabled.')
        print('No new wallet or payment was submitted. Old requests without an API setup proof retain their original review requirements.')
    except BaseException:
        for path,(data,stat) in saved.items():replace(path,data,stat)
        REVIEW_DROP.unlink(missing_ok=True);authorization.unlink(missing_ok=True)
        for path in proof_paths:path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'])
        subprocess.run(['systemctl','restart',PRIVATE,API_UNIT],timeout=60)
        print('Automatic setup deployment failed; previous policy/configuration restored. Audit evidence preserved.')
        raise


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('artifact');parser.add_argument('commit');parser.add_argument('sha256');parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    if args.activate:
        try:deploy(args)
        except Exception as error:raise SystemExit('Automatic setup stopped: '+str(error)) from None
    else:print('Plan: BSC Mainnet Tenant API wallet setup without human approval; no transfer policy changes.')
