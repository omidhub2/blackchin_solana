#!/usr/bin/env python3
"""Switch BSC Mainnet to one USD budget per tenant; preserve original history."""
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

BASE=Path('/opt/blackchin-production/releases')
FOLDER=Path('/etc/blackchin-evm/bsc_mainnet')
REVIEW=Path('/etc/blackchin-evm/review.json')
PRIVATE='blackchin-dashboard-authority-review.service'
API='blackchin-evm-api@bsc_mainnet.service'
WORKER='blackchin-evm-worker@bsc_mainnet.service'
PRIVATE_DROP=Path('/etc/systemd/system')/(PRIVATE+'.d/98-network-usd.conf')
FILES=('engine.mjs','settings.mjs','review.mjs','network-policy.mjs','usd-prices.mjs','domain.mjs','rpc.mjs','config.mjs')

def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)
def sql(query):return run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_bsc_mainnet',input=query,text=True,capture_output=True).stdout.strip()
def cwd(unit):return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)
def public_file(path):
    if path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o022:raise RuntimeError('Unsafe service override.')
    return path.read_bytes(),path.stat()
def legacy_check():
    count=sql("SELECT count(*) FROM evm_withdrawals WHERE status NOT IN('failed','rejected') AND (status NOT IN('completed','confirmed') OR created_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') OR updated_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'));")
    if count!='0':raise RuntimeError('Existing unfinished or same-day legacy withdrawals require valuation before switching. No quota history reset or payment resumed.')

def main(args):
    if not args.activate:
        print('Plan: additive BSC migration, network-wide USD budget, fresh contract prices, private MFA settings and dashboard. No payment or automatic policy activation.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run --activate with sudo. No Vault token or database password required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or any(not re.fullmatch('[a-f0-9]{64}',v) for v in (args.runtime_sha,args.ui_sha)):raise RuntimeError('Exact artifact identities required.')
    descriptor=os.open('/run/lock/blackchin-bsc-network-usd.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(descriptor).st_uid!=0 or os.fstat(descriptor).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(descriptor,fcntl.LOCK_EX|fcntl.LOCK_NB)
    scripts=Path(__file__).resolve().parent
    runtime_artifact=scripts.parent/'dist'/('blackchin-evm-'+args.commit+'.tar.gz')
    ui_artifact=scripts.parent/'dist'/('dashboard-ui-'+args.commit+'.tar.gz')
    for path,expected in ((runtime_artifact,args.runtime_sha),(ui_artifact,args.ui_sha)):
        with path.open('rb') as stream:
            if hashlib.file_digest(stream,'sha256').hexdigest()!=expected:raise RuntimeError('Artifact checksum mismatch.')
    helper=runpy.run_path(str(scripts/'activate-bsc-mainnet-receive.py'))
    protected,replace,probe=[helper[name] for name in ('protected','replace','probe')]
    runtime=Path('/opt/blackchin-evm/releases')/args.commit
    if runtime.exists():
        if runtime.is_symlink() or runtime.stat().st_uid!=0 or runtime.stat().st_mode&0o022 or (runtime/'DEPLOYED_COMMIT').read_text().strip()!=args.commit:raise RuntimeError('Unexpected existing runtime.')
    else:runtime=helper['install'](runtime_artifact,args.commit,args.runtime_sha)
    saved={path:protected(path) for path in (FOLDER/'api.json',FOLDER/'worker.json',REVIEW)}
    for unit in (API,WORKER):
        path=Path('/etc/systemd/system')/(unit+'.d/10-pinned-runtime.conf');saved[path]=public_file(path)
    old_private=public_file(PRIVATE_DROP) if PRIVATE_DROP.exists() else None
    api=json.loads(saved[FOLDER/'api.json'][0]);worker=json.loads(saved[FOLDER/'worker.json'][0]);registry=json.loads(saved[REVIEW][0]);entries=[r for r in registry['networks'] if r['networkId']=='bsc-mainnet']
    if len(entries)!=1 or api['networkId']!='bsc-mainnet' or worker['networkId']!='bsc-mainnet':raise RuntimeError('Exact BSC network identities required.')
    modes=[row.get('policyMode','per-asset') for row in (api,worker,entries[0])]
    if len(set(modes))!=1:raise RuntimeError('Mixed policy modes preserved for inspection.')
    already=modes[0]=='network-usd'
    if not already:legacy_check()
    original=(runtime/'services/evm/sql/business.sql').read_bytes()
    if sql('SELECT checksum FROM evm_schema_migrations WHERE version=1;')!=hashlib.sha256(original).hexdigest():raise RuntimeError('Original schema history checksum mismatch.')
    migration=(runtime/'services/evm/sql/002_network_usd_policy.sql').read_text()
    grants=(runtime/'services/evm/sql/002_network_usd_grants.sql').read_text()
    checksum=hashlib.sha256((migration+grants).encode()).hexdigest()
    installed=sql('SELECT checksum FROM evm_schema_migrations WHERE version=2;')
    if installed and installed!=checksum:raise RuntimeError('USD migration history drift detected.')
    if sql('SELECT count(*) FROM evm_schema_migrations WHERE version NOT IN(1,2);')!='0':raise RuntimeError('Unexpected migration history.')
    previous=cwd(PRIVATE);target=BASE/(args.commit+'-network-usd')
    if target.exists():
        if target.is_symlink() or target.stat().st_uid!=0 or (previous!=target and (target/'NETWORK_USD_BASE').read_text().strip()!=str(previous)) or any((target/'services/evm'/name).read_bytes()!=(runtime/'services/evm'/name).read_bytes() for name in FILES):raise RuntimeError('Existing private runtime preserved for inspection.')
    else:
        if previous.parent!=BASE or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected private identity runtime.')
        if (previous/'services/evm/package-lock.json').read_bytes()!=(runtime/'services/evm/package-lock.json').read_bytes():raise RuntimeError('Private dependency lock mismatch.')
        with tempfile.TemporaryDirectory(prefix='.network-usd-',dir=BASE) as folder:
            staged=Path(folder)/'release';shutil.copytree(previous,staged,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
            for name in FILES:
                path=staged/'services/evm'/name;temporary=path.with_name(name+'.replace');shutil.copyfile(runtime/'services/evm'/name,temporary);temporary.chmod(0o644);temporary.replace(path)
            (staged/'NETWORK_USD_BASE').write_text(str(previous)+'\n');staged.chmod(0o755);staged.rename(target)
    backup=Path('/var/backups/blackchin')/('network-usd-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()));backup.mkdir(mode=0o700,parents=True)
    for index,(path,(data,_)) in enumerate(saved.items()):
        fd=os.open(backup/(str(index)+'-'+path.name),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    if old_private:
        fd=os.open(backup/'private-override.conf',os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(old_private[0])
    def private_drop(data):
        PRIVATE_DROP.parent.mkdir(mode=0o755,exist_ok=True);temp=PRIVATE_DROP.with_name(PRIVATE_DROP.name+'.tmp-'+str(os.getpid()))
        fd=os.open(temp,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
        temp.replace(PRIVATE_DROP)
    try:
        run('systemctl','stop',API,WORKER,PRIVATE,timeout=60)
        if not already:legacy_check()
        if not installed:
            sql("BEGIN; SET LOCAL ROLE evm_bsc_mainnet_migrator; SELECT pg_advisory_xact_lock(hashtext('bsc-mainnet:usd-migration'));\n"+migration+'\n'+grants+"\nINSERT INTO evm_schema_migrations(version,checksum) VALUES(2,'"+checksum+"'); COMMIT;")
        api['policyMode']='network-usd';worker['policyMode']='network-usd';entries[0]['policyMode']='network-usd'
        for path,row in ((FOLDER/'api.json',api),(FOLDER/'worker.json',worker),(REVIEW,registry)):replace(path,(json.dumps(row,indent=2)+'\n').encode(),saved[path][1])
        for unit in (API,WORKER):
            path=Path('/etc/systemd/system')/(unit+'.d/10-pinned-runtime.conf');replace(path,('[Service]\nWorkingDirectory='+str(runtime)+'\n').encode(),saved[path][1])
        private_drop(('[Service]\nWorkingDirectory='+str(target)+'\n').encode())
        run('systemctl','daemon-reload');run('systemctl','start',PRIVATE,API,WORKER,timeout=60)
        for _ in range(25):
            try:
                health=probe(runtime)
                if health.get('policyMode')=='network-usd' and probe(runtime,True).get('ready') is True:break
            except Exception:pass
            time.sleep(2)
        else:raise RuntimeError('USD policy API/private review readiness failed.')
        run('systemctl','is-active','--quiet',API,WORKER,PRIVATE,'blackchin-api')
    except BaseException:
        run('systemctl','stop',API,WORKER,timeout=60)
        if not already and sql("SELECT to_regclass('public.evm_usd_reservations') IS NOT NULL;")=='t' and sql('SELECT count(*) FROM evm_usd_reservations;')!='0':
            print('USD reservations exist. API/worker stopped for inspection; USD configuration and financial evidence preserved. Legacy policy mode was NOT restored.');raise
        for path,(data,stat) in saved.items():replace(path,data,stat)
        if old_private:private_drop(old_private[0])
        else:PRIVATE_DROP.unlink(missing_ok=True)
        run('systemctl','daemon-reload');run('systemctl','restart',PRIVATE,API,WORKER,timeout=60)
        print('Previous configuration restored. Additive migration and audit history preserved.');raise
    # UI failure restores only UI; the verified USD enforcement must remain active.
    if cwd('blackchin-web')!=Path('/opt/blackchin-production/web-releases')/args.commit:
        run('python3',str(scripts/'deploy-dashboard-ui.py'),str(ui_artifact),args.commit,args.ui_sha,'--activate')
    print('BSC network USD policy active. One policy per tenant covers BNB and all supported tokens.')
    print('Existing per-token policies are retained as history and are not used in USD mode. Configure the new USD policy in Security; no policy auto-enabled or payment sent.')
    if health.get('executionReady') is not True:print('Network workers are still degraded; inspect Network Status before testing a payment.')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('commit');parser.add_argument('runtime_sha');parser.add_argument('ui_sha');parser.add_argument('--activate',action='store_true');args=parser.parse_args()
    try:main(args)
    except subprocess.CalledProcessError:raise SystemExit('USD policy deployment stopped by a failed validation/service check. No secrets printed.') from None
    except Exception as error:raise SystemExit('USD policy deployment stopped: '+str(error)) from None
