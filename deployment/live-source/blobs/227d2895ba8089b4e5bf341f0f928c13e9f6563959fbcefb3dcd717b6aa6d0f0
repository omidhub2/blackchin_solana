#!/usr/bin/env python3
"""Install a verified isolated runtime and activate fresh BSC Mainnet receive-only."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request

BASE = Path('/etc/blackchin-evm')
FOLDER = BASE/'bsc_mainnet'
BRIDGE = Path('/etc/blackchin-production/evm-bridge.json')
REVIEW = BASE/'review.json'
NETWORK = 'bsc-mainnet'
DB = 'blackchin_evm_bsc_mainnet'
UNITS = ['blackchin-evm-api@bsc_mainnet.service','blackchin-evm-worker@bsc_mainnet.service']
PRIVATE_REVIEW = 'blackchin-dashboard-authority-review.service'


def run(*args, **kwargs):
    return subprocess.run(args,check=True,cwd='/',**kwargs)


def sql(query):
    return run('runuser','-u','postgres','--','psql','-X','-w','-v','ON_ERROR_STOP=1','-At','-d',DB,'-c',query,capture_output=True,text=True).stdout.strip()


def protected(path):
    if path.is_symlink() or path.stat().st_uid != 0 or path.stat().st_mode & 0o007:
        raise RuntimeError('Unsafe protected configuration: '+str(path))
    return path.read_bytes(),path.stat()


def replace(path,data,stat):
    temporary=path.with_name(path.name+'.mainnet-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,stat.st_mode&0o777)
    with os.fdopen(fd,'wb') as stream:
        stream.write(data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,stat.st_uid,stat.st_gid)
    temporary.replace(path)


def install(artifact,commit,checksum):
    target=Path('/opt/blackchin-evm/releases')/commit
    if target.exists() or target.is_symlink():
        raise RuntimeError('Existing runtime release preserved; inspect before retrying.')
    with tempfile.TemporaryDirectory(prefix='.bsc-mainnet-',dir=target.parent) as temporary:
        stage=Path(temporary)/'release';stage.mkdir(mode=0o755)
        with tempfile.TemporaryFile(dir=temporary) as snapshot:
            with artifact.open('rb') as original:
                shutil.copyfileobj(original,snapshot)
            snapshot.seek(0)
            if hashlib.file_digest(snapshot,'sha256').hexdigest()!=checksum:
                raise RuntimeError('Runtime artifact checksum mismatch.')
            snapshot.seek(0)
            with tarfile.open(fileobj=snapshot,mode='r:gz') as archive:
                members=archive.getmembers()
                if sum(member.size for member in members)>300*1024**2:
                    raise RuntimeError('Unexpected runtime artifact size.')
                allowed={'services','src','infra','DEPLOYED_COMMIT'}
                for member in members:
                    parts=Path(member.name).parts
                    if Path(member.name).is_absolute() or '..' in parts or '\\' in member.name or (parts and parts[0] not in allowed) or not(member.isfile() or member.isdir() or member.issym()):
                        raise RuntimeError('Unexpected runtime artifact entry.')
                archive.extractall(stage,filter='data')
        if (stage/'DEPLOYED_COMMIT').read_text().strip()!=commit:
            raise RuntimeError('Runtime source identity mismatch.')
        if 'WITHDRAWALS_DISABLED' not in (stage/'services/evm/engine.mjs').read_text() or 'scannerBatchSize' not in (stage/'services/evm/worker.mjs').read_text():
            raise RuntimeError('Receive-only runtime guard is missing.')
        for path in [stage,*stage.rglob('*')]:
            if not path.is_symlink():
                path.chmod(0o755 if path.is_dir() or path.stat().st_mode&0o111 else 0o644)
        stage.rename(target)
    return target


def probe(runtime,authority=False):
    if authority:
        code="import{readFileSync}from'node:fs';import{privateClient}from'"+str(runtime/'services/evm/transport.mjs')+"';const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE));const f=privateClient({networkId:c.networkId,key:readFileSync(c.authorityKeyFile,'utf8').trim(),audience:'authority',url:c.authorityUrl});console.log(JSON.stringify(await f('/health')));"
        user='evm_bsc_mainnet_worker'
        env=['EVM_CONFIG_FILE='+str(FOLDER/'worker.json')]
    else:
        code="import{evmBridge}from'/opt/blackchin-production/current/src/infrastructure/security/evm-bridge.js';console.log(JSON.stringify(await evmBridge('bsc-mainnet',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{})));"
        user='blackchin';env=['EVM_BRIDGE_CONFIG_FILE='+str(BRIDGE)]
    result=run('runuser','-u',user,'--','env',*env,'/usr/bin/node','--input-type=module','-e',code,capture_output=True,text=True,timeout=30)
    return json.loads(result.stdout)


def activate(args):
    if os.geteuid()!=0:
        raise SystemExit('Run --activate with sudo. No Vault administrator token required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):
        raise RuntimeError('Exact artifact commit and SHA256 required.')
    lock=os.open('/run/lock/blackchin-bsc-mainnet-enable.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:
        raise RuntimeError('Unsafe activation lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    saved={path:protected(path) for path in (BRIDGE,REVIEW,FOLDER/'api.json',FOLDER/'worker.json')}
    registries={path:json.loads(saved[path][0]) for path in (BRIDGE,REVIEW)}
    for value in registries.values():
        if not isinstance(value.get('networks'),list) or any(row['networkId']==NETWORK for row in value['networks']):
            raise RuntimeError('Existing Mainnet registry entry preserved.')
    api,worker=[json.loads(saved[path][0]) for path in (FOLDER/'api.json',FOLDER/'worker.json')]
    helper=runpy.run_path(str(Path(__file__).with_name('configure-bsc-mainnet-signer.py')))
    rpc=runpy.run_path(str(Path(__file__).with_name('configure-evm-testnet-services.py')))['rpc']
    for config,role in ((api,'api'),(worker,'worker')):
        if config['networkId']!=NETWORK or config['withdrawalsEnabled'] is not False or config['rpcUrl']!=helper['RPC'] or config['genesisHash']!=helper['GENESIS'] or config['database']!={'host':'/var/run/postgresql','database':DB,'user':'evm_bsc_mainnet_'+role}:
            raise RuntimeError('Only exact receive-only Mainnet configuration may be activated.')
    if api['executionEnabled'] is not False:
        raise RuntimeError('Expected execution-disabled Mainnet API.')
    tables=('evm_roots','evm_accounts','evm_operations','evm_withdrawals','evm_chain_events','evm_scanner_cursor')
    if sql('SELECT '+'+'.join('(SELECT count(*) FROM '+table+')' for table in tables))!='0':
        raise RuntimeError('Initial activation requires empty Mainnet wallet/evidence tables. Data preserved.')
    if sql("SELECT count(*) FROM evm_assets WHERE kind<>'native' OR enabled<>true")!='0':
        raise RuntimeError('Only native BNB may be enabled for this receive-only test.')
    if int(rpc(helper['RPC'],'eth_chainId'),16)!=56 or rpc(helper['RPC'],'eth_getBlockByNumber',['0x0',False])['hash']!=helper['GENESIS']:
        raise RuntimeError('Mainnet RPC identity mismatch.')
    head=int(rpc(helper['RPC'],'eth_blockNumber'),16)
    worker.update(scannerStartHeight=str(max(0,head-20)),scannerBatchSize=100,withdrawalsEnabled=False)
    for unit in (*UNITS,):
        state=subprocess.run(['systemctl','is-active',unit],cwd='/',capture_output=True,text=True).stdout.strip()
        if state not in ('inactive','failed','unknown'):
            raise RuntimeError('Existing Mainnet service preserved.')
    drops=[]
    for kind in ('api','worker'):
        path=Path('/etc/systemd/system/blackchin-evm-'+kind+'@bsc_mainnet.service.d/10-pinned-runtime.conf')
        if path.exists() or path.is_symlink():
            raise RuntimeError('Existing Mainnet service override preserved.')
        drops.append(path)
    for unit in ('blackchin-api','blackchin-web',PRIVATE_REVIEW,'blackchin-signer','blackchin-authority','walwel-api','walwel-web'):
        run('systemctl','is-active','--quiet',unit)
    for kind in ('api','worker'):
        run('systemctl','cat','blackchin-evm-'+kind+'@.service',stdout=subprocess.DEVNULL)
    runtime=install(Path(args.artifact),args.commit,args.sha256)
    mapping=runpy.run_path(str(Path(__file__).with_name('connect-evm-testnet-review.py')))
    prepare=mapping['prepare'];scope=prepare.__globals__
    scope.update(NETWORKS=('bsc_mainnet',),MAP='blackchin_bsc_mainnet_review',MARKER='# BLACKCHIN BSC MAINNET REVIEW',BACKUP_SUFFIX='.before-bsc-mainnet-review')
    prepare()
    backup=Path('/var/backups/blackchin')/('bsc-mainnet-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime()))
    backup.mkdir(mode=0o700,parents=True)
    for index,(path,(data,_)) in enumerate(saved.items()):
        fd=os.open(backup/(str(index)+'-'+path.name),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    try:
        for path in drops:
            path.parent.mkdir(mode=0o755)
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
            with os.fdopen(fd,'w') as stream:stream.write('[Service]\nWorkingDirectory='+str(runtime)+'\n')
        replace(FOLDER/'worker.json',(json.dumps(worker,indent=2)+'\n').encode(),saved[FOLDER/'worker.json'][1])
        for registry,entry in ((BRIDGE,FOLDER/'bridge-entry.json'),(REVIEW,FOLDER/'review-entry.json')):
            protected(entry)
            row=json.loads(entry.read_bytes())
            if row['networkId']!=NETWORK:raise RuntimeError('Staged registry network mismatch.')
            registries[registry]['networks'].append(row)
            replace(registry,(json.dumps(registries[registry],indent=2)+'\n').encode(),saved[registry][1])
        run('systemctl','daemon-reload')
        run('systemctl','restart',PRIVATE_REVIEW,timeout=60)
        for _ in range(20):
            try:
                if probe(runtime,True).get('ready') is True:break
            except Exception:pass
            time.sleep(1)
        else:raise RuntimeError('Mainnet Authority authenticated probe failed.')
        run('systemctl','start',*UNITS,timeout=60)
        stable=0
        for _ in range(30):
            try:
                health=probe(runtime)
                workers={row['name']:row['status'] for row in health['workers']}
                lag=int(rpc(helper['RPC'],'eth_blockNumber'),16)-int(sql('SELECT height FROM evm_scanner_cursor'))
                healthy=health['ready'] is True and health['withdrawalsEnabled'] is False and workers.get('withdrawals')=='disabled' and all(workers.get(name)=='ok' for name in ('custody','scanner','webhooks')) and 0<=lag<=120
            except Exception:healthy=False
            stable=stable+1 if healthy else 0
            if stable>=2:break
            time.sleep(3)
        else:raise RuntimeError('Receive-only workers did not become healthy and keep up with BSC.')
        api['executionEnabled']=True
        replace(FOLDER/'api.json',(json.dumps(api,indent=2)+'\n').encode(),saved[FOLDER/'api.json'][1])
        run('systemctl','restart',UNITS[0],timeout=45)
        for _ in range(15):
            try:
                health=probe(runtime)
                if health.get('executionReady') is True and health.get('withdrawalsEnabled') is False:break
            except Exception:pass
            time.sleep(2)
        else:raise RuntimeError('Receive-only readiness probe failed.')
        guard="import{evmBridge}from'/opt/blackchin-production/current/src/infrastructure/security/evm-bridge.js';try{await evmBridge('bsc-mainnet',{kind:'dashboard',role:'admin',userId:'preflight'},'submit',{tenantId:'1',idempotencyKey:'receive-only-preflight'});process.exit(1);}catch(e){if(e.code!=='WITHDRAWALS_DISABLED')process.exit(1);}"
        run('runuser','-u','blackchin','--','env','EVM_BRIDGE_CONFIG_FILE='+str(BRIDGE),'/usr/bin/node','--input-type=module','-e',guard,capture_output=True,timeout=30)
        for url in ('http://127.0.0.1:3000/health/ready','https://91.239.211.189/login','https://91.239.211.189:9443/'):
            with urllib.request.urlopen(url,timeout=10) as response:
                if response.status!=200:raise RuntimeError('Existing application readiness failed.')
        run('systemctl','enable',*UNITS)
        print('BSC Mainnet receive-only API, custody setup, scanner and webhooks verified.')
        print('Withdrawals disabled. Existing network registries preserved and extended only with BSC Mainnet.')
        print('No HD root, address or payment created. Create a new HD root in the dashboard next; do not deposit yet.')
    except BaseException:
        subprocess.run(['systemctl','stop',*UNITS],timeout=60)
        subprocess.run(['systemctl','disable',*UNITS])
        for path,(data,stat) in saved.items():replace(path,data,stat)
        for path in drops:path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'])
        subprocess.run(['systemctl','restart',PRIVATE_REVIEW],timeout=60)
        print('Activation failed. Registry/configuration restored; Mainnet API/worker stopped. Keys and scanner evidence preserved.')
        raise


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('artifact');parser.add_argument('commit');parser.add_argument('sha256')
    parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    if args.activate:
        try:activate(args)
        except Exception as error:raise SystemExit('Mainnet activation stopped: '+str(error)) from None
    else:print('Plan: isolated BSC Mainnet receive-only runtime; no Solana or testnet service restart.')
