#!/usr/bin/env python3
"""Install the verified BSC catalog, private token importer and dashboard UI."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tempfile
import time

PRIVATE='blackchin-dashboard-authority-review.service'
API='blackchin-evm-api@bsc_mainnet.service'
REVIEW=Path('/etc/blackchin-evm/review.json')
REVIEW_DROP=Path('/etc/systemd/system')/(PRIVATE+'.d/97-token-import.conf')
API_DROP=Path('/etc/systemd/system')/(API+'.d/10-pinned-runtime.conf')
FILES=('domain.mjs','rpc.mjs','config.mjs','settings.mjs','review.mjs')

def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)
def cwd(unit):return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)
def protected_override(path):
    if path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o022:raise RuntimeError('Unsafe service override.')
    return path.read_bytes(),path.stat()
def main(args):
    if not args.activate:
        print('Plan: enable 20 BSC tokens, private MFA token import, and dashboard asset search. Use --activate with sudo.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run with sudo. No Vault token or database password required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or any(not re.fullmatch('[a-f0-9]{64}',value) for value in (args.runtime_sha,args.ui_sha)):raise RuntimeError('Exact build identities required.')
    lock=os.open('/run/lock/blackchin-bsc-token-import.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    scripts=Path(__file__).resolve().parent
    runtime_artifact=scripts.parent/'dist'/('blackchin-evm-'+args.commit+'.tar.gz')
    ui_artifact=scripts.parent/'dist'/('dashboard-ui-'+args.commit+'.tar.gz')
    for path,expected in ((runtime_artifact,args.runtime_sha),(ui_artifact,args.ui_sha)):
        with path.open('rb') as stream:
            if hashlib.file_digest(stream,'sha256').hexdigest()!=expected:raise RuntimeError('Artifact checksum mismatch.')
    catalog_command=['python3',str(scripts/'enable-bsc-token-catalog.py'),str(runtime_artifact),args.commit,args.runtime_sha]
    run(*catalog_command) # Installs immutable runtime and performs read-only preflight.
    runtime=Path('/opt/blackchin-evm/releases')/args.commit
    helpers=runpy.run_path(str(scripts/'activate-bsc-mainnet-receive.py'))
    protected,replace,probe=[helpers[key] for key in ('protected','replace','probe')]
    saved_review=protected(REVIEW);saved_api=protected_override(API_DROP)
    saved_drop=protected_override(REVIEW_DROP) if REVIEW_DROP.exists() else None
    previous=cwd(PRIVATE)
    base=Path('/opt/blackchin-production/releases')
    if previous.parent!=base or previous.is_symlink() or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected private identity runtime.')
    target=base/(args.commit+'-token-import')
    if target.exists():
        if target!=previous or target.is_symlink() or target.stat().st_uid!=0:raise RuntimeError('Existing private runtime preserved for inspection.')
        if any((target/'services/evm'/name).read_bytes()!=(runtime/'services/evm'/name).read_bytes() for name in FILES):raise RuntimeError('Private runtime source mismatch.')
    else:
        if (runtime/'services/evm/package-lock.json').read_bytes()!=(previous/'services/evm/package-lock.json').read_bytes():raise RuntimeError('Private runtime dependency mismatch.')
        with tempfile.TemporaryDirectory(prefix='.token-import-',dir=base) as directory:
            staged=Path(directory)/'release'
            shutil.copytree(previous,staged,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
            for name in FILES:
                path=staged/'services/evm'/name
                temporary=path.with_name(name+'.replace')
                shutil.copyfile(runtime/'services/evm'/name,temporary);temporary.chmod(0o644);temporary.replace(path)
            (staged/'TOKEN_IMPORT_BASE').write_text(str(previous)+'\n')
            staged.chmod(0o755);staged.rename(target)
    registry=json.loads(saved_review[0]);entries=[row for row in registry['networks'] if row['networkId']=='bsc-mainnet']
    if len(entries)!=1:raise RuntimeError('Exactly one private BSC review entry required.')
    entries[0]['tokenLogsUrl']='https://bsc-rpc.publicnode.com'
    backup=Path('/var/backups/blackchin')/('token-import-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()))
    backup.mkdir(mode=0o700,parents=True)
    for name,data in [('review.json',saved_review[0]),('api-override.conf',saved_api[0]),('review-override.conf',saved_drop[0] if saved_drop else b'')]:
        fd=os.open(backup/name,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    def write_review_drop(data):
        REVIEW_DROP.parent.mkdir(mode=0o755,exist_ok=True)
        temporary=REVIEW_DROP.with_name(REVIEW_DROP.name+'.tmp-'+str(os.getpid()))
        fd=os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
        temporary.replace(REVIEW_DROP)
    try:
        replace(REVIEW,(json.dumps(registry,indent=2)+'\n').encode(),saved_review[1])
        replace(API_DROP,('[Service]\nWorkingDirectory='+str(runtime)+'\n').encode(),saved_api[1])
        write_review_drop(('[Service]\nWorkingDirectory='+str(target)+'\n').encode())
        run('systemctl','daemon-reload');run('systemctl','restart',PRIVATE,API,timeout=60)
        for _ in range(25):
            try:
                if probe(runtime,True).get('ready') is True and probe(runtime).get('withdrawalsEnabled') is False:break
            except Exception:pass
            time.sleep(2)
        else:raise RuntimeError('Private review/API readiness failed.')
        # This helper restores previous assets/worker configuration on failure.
        run(*catalog_command,'--activate')
    except BaseException:
        replace(REVIEW,saved_review[0],saved_review[1]);replace(API_DROP,saved_api[0],saved_api[1])
        if saved_drop:write_review_drop(saved_drop[0])
        else:REVIEW_DROP.unlink(missing_ok=True)
        run('systemctl','daemon-reload');run('systemctl','restart',PRIVATE,API,timeout=60)
        print('Backend activation stopped; previous private review and API configuration restored.')
        raise
    # UI deployment has its own rollback. The verified token backend remains
    # active if the UI cannot start, so deposited-token history is not disturbed.
    ui_target=Path('/opt/blackchin-production/web-releases')/args.commit
    if cwd('blackchin-web')!=ui_target:
        try:run('python3',str(scripts/'deploy-dashboard-ui.py'),str(ui_artifact),args.commit,args.ui_sha,'--activate')
        except BaseException:
            print('Token backend is active; UI deployment failed and restored the previous UI. Re-run this command to resume.')
            raise
    run('systemctl','is-active','--quiet',PRIVATE,API,'blackchin-web','blackchin-api','blackchin-evm-worker@bsc_mainnet')
    print('20 BSC tokens and custom token import verified. Open BNB Smart Chain > Network > Import token.')
    print('Existing second-admin MFA is required to save imports. Mainnet withdrawals remain disabled; no payment sent.')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('commit');parser.add_argument('runtime_sha');parser.add_argument('ui_sha');parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    try:main(args)
    except subprocess.CalledProcessError:raise SystemExit('Token deployment stopped by a failed validation/service check. No secrets printed.') from None
    except Exception as error:raise SystemExit('Token deployment stopped: '+str(error)) from None
