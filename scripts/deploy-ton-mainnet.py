#!/usr/bin/env python3
"""Install isolated TON plus shared UI. Preserve effective runtimes and rollback routing."""
import argparse
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import pwd
import grp
import re
import runpy
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request

BASE=Path('/etc/blackchin-ton')
FOLDER=BASE/'ton_mainnet'
PRIVATE='blackchin-dashboard-authority-review'
SITE=Path('/etc/nginx/sites-available/blackchin-ip.conf')
SHARED=('blackchin-api',PRIVATE,'walwel-api','blackchin-web','walwel-web')
API_FILES=('src/api/server.js','src/api/routes/dashboard.routes.js','src/api/routes/evm.routes.js','src/api/routes/ton.routes.js','src/infrastructure/security/ton-bridge.js','src/core/networks/catalog.js')

def transport_group(suffix):
    # Ubuntu groupadd limits group names to 32 characters. Keep existing valid
    # identities unchanged when resuming a partially prepared deployment.
    if suffix == 'authority-transport':
        return 'blackchin-ton-auth-transport'
    return 'blackchin-ton-' + suffix


def run(*args,**kwargs):
    return subprocess.run(list(args),check=True,cwd='/',**kwargs)

def current(unit):
    return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)

def sql(statement,database='postgres'):
    return run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d',database,input=statement,text=True,capture_output=True).stdout.strip()

def save(path,data,group='root',mode=0o640,replace=False):
    if path.is_symlink():raise RuntimeError('Unexpected configuration symlink')
    if not replace and path.exists():
        meta=path.stat()
        if not path.is_file() or meta.st_uid!=0 or meta.st_mode&0o777!=mode or meta.st_gid!=grp.getgrnam(group).gr_gid:raise RuntimeError('Existing protected configuration permissions differ')
        return
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary=path.with_name(path.name+'.ton-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as stream:stream.write(data.encode() if isinstance(data,str) else data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,0,grp.getgrnam(group).gr_gid);os.chmod(temporary,mode);temporary.replace(path)

def js(value):return json.dumps(value,indent=2)+'\n'

def extract(artifact,checksum,commit):
    target=Path('/opt/blackchin-ton/releases')/commit
    if target.exists():
        if target.is_symlink() or target.stat().st_uid!=0 or (target/'DEPLOYED_COMMIT').read_text().strip()!=commit:raise RuntimeError('Unexpected TON release')
        return target
    target.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.ton-',dir=target.parent) as temp:
        stage=Path(temp)/'release';stage.mkdir()
        with tempfile.TemporaryFile(dir=temp) as stream:
            with artifact.open('rb') as original:shutil.copyfileobj(original,stream)
            stream.seek(0)
            if hashlib.file_digest(stream,'sha256').hexdigest()!=checksum:raise RuntimeError('TON artifact checksum mismatch')
            stream.seek(0)
            with tarfile.open(fileobj=stream,mode='r:gz') as archive:
                if sum(member.size for member in archive.getmembers())>3*1024**3:raise RuntimeError('Unexpected TON artifact size')
                archive.extractall(stage,filter='data')
        if (stage/'DEPLOYED_COMMIT').read_text().strip()!=commit:raise RuntimeError('TON artifact commit mismatch')
        for path in [stage,*stage.rglob('*')]:
            if not path.is_symlink():path.chmod(0o755 if path.is_dir() else 0o644)
        stage.rename(target)
    return target

def overlay(unit,release,files):
    previous=current(unit);target=previous.parent/(release.name+'-ton-'+unit)
    if not target.exists():shutil.copytree(previous,target,symlinks=True,copy_function=os.link)
    modules=target/'node_modules'
    if modules.is_symlink():
        source=modules.resolve(strict=True);modules.unlink();shutil.copytree(source,modules,symlinks=True,copy_function=os.link)
    for name in files:
        source=release/name;destination=target/name;destination.parent.mkdir(parents=True,exist_ok=True)
        temp=destination.with_name(destination.name+'.ton-'+str(os.getpid()));shutil.copyfile(source,temp);os.chmod(temp,0o644);temp.replace(destination)
    tone=target/'services/ton'
    if not tone.exists():tone.parent.mkdir(exist_ok=True);tone.symlink_to(release/'services/ton',target_is_directory=True)
    scope=target/'node_modules/@ton'
    if scope.is_symlink():
        source=scope.resolve(strict=True);scope.unlink();shutil.copytree(source,scope,symlinks=True,copy_function=os.link)
    sdk=scope/'core'
    if not sdk.exists():sdk.parent.mkdir(parents=True,exist_ok=True);sdk.symlink_to(release/'node_modules/@ton/core',target_is_directory=True)
    return target

def wait(url):
    for _ in range(50):
        try:
            with urllib.request.urlopen(url,timeout=4) as response:
                if response.status==200:return
        except Exception:pass
        time.sleep(1)
    raise RuntimeError('HTTPS or local readiness failed')

def main(args):
    if os.geteuid()!=0:raise RuntimeError('Run deployment with sudo')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):raise RuntimeError('Exact artifact identity required')
    lock=os.open('/run/lock/blackchin-ton-deploy.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:raise RuntimeError('Another TON deployment is still running; finish or stop that invocation first.') from None
    if not (BASE/'toncenter.env').exists():run('python3',str(Path(__file__).with_name('store-toncenter-credentials.py')))
    meta=(BASE/'toncenter.env').lstat()
    if not (BASE/'toncenter.env').is_file() or meta.st_uid!=0 or meta.st_mode&0o077:raise RuntimeError('Root-only TON provider environment required')
    values=dict(line.split('=',1) for line in (BASE/'toncenter.env').read_text().splitlines() if line and not line.startswith('#'))
    key=values['TONCENTER_API_KEY'];anchor=values['TON_ZEROSTATE_ROOT_HASH']
    if not re.fullmatch('[A-Za-z0-9._-]{16,256}',key):raise RuntimeError('Invalid protected TON key')
    for role in ('api','worker','signer','migrator','reviewer','authority'):
        user='ton_mainnet_'+role
        if role not in ('reviewer','authority'):
            try:pwd.getpwnam(user)
            except KeyError:run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin',user)
        if not sql("SELECT 1 FROM pg_roles WHERE rolname='"+user+"'"):
            sql('CREATE ROLE '+user+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;')
    try:grp.getgrnam('blackchin-ton-readers')
    except KeyError:run('groupadd','--system','blackchin-ton-readers')
    for user in ('blackchin','blackchin-authority-review','ton_mainnet_api','ton_mainnet_worker','ton_mainnet_signer','ton_mainnet_migrator'):
        run('usermod','-a','-G','blackchin-ton-readers',user)
    BASE.chmod(0o750);os.chown(BASE,0,grp.getgrnam('blackchin-ton-readers').gr_gid)
    FOLDER.mkdir(mode=0o750,exist_ok=True);os.chown(FOLDER,0,grp.getgrnam('blackchin-ton-readers').gr_gid)
    release=extract(Path(args.artifact),args.sha256,args.commit)
    baselines=json.loads((release/'TON_BASELINES.json').read_text())
    def verify_sources():
        for unit,files in baselines.items():
            previous=current(unit)
            for name,expected in files.items():
                actual=hashlib.sha256((previous/name).read_bytes()).hexdigest()
                new=hashlib.sha256((release/name).read_bytes()).hexdigest()
                if actual not in (expected,new):raise RuntimeError('Existing runtime has an unreviewed source difference: '+unit+'/'+name)
    verify_sources()
    groups={'rpc':('ton_mainnet_api','ton_mainnet_worker','blackchin-authority-review'),'bridge':('blackchin','ton_mainnet_api'),'authorization':('blackchin','ton_mainnet_worker','blackchin-authority-review'),'setup':('ton_mainnet_api','blackchin-authority-review'),'signer-transport':('ton_mainnet_worker','ton_mainnet_signer'),'authority-transport':('ton_mainnet_worker','blackchin-authority-review'),'webhooks':('ton_mainnet_api','ton_mainnet_worker')}
    for suffix,members in groups.items():
        name=transport_group(suffix)
        try:grp.getgrnam(name)
        except KeyError:run('groupadd','--system',name)
        for member in members:run('usermod','-a','-G',name,member)
    save(BASE/'provider.key',key+'\n','blackchin-ton-rpc')
    common={'networkId':'ton-mainnet','chainId':'-239','zerostateRootHash':anchor,'rpcKeyFile':str(BASE/'provider.key'),'rpcIntervalMs':1100}
    save(FOLDER/'probe.json',js(common),'blackchin-ton-readers')
    run('node',str(release/'services/ton/check.mjs'),'--provider',str(FOLDER/'probe.json'))
    names={kind:'blackchin_ton_mainnet'+('' if kind=='business' else '_'+kind) for kind in ('business','signer','authority')}
    for name in names.values():
        if not sql("SELECT 1 FROM pg_database WHERE datname='"+name+"'"):sql('CREATE DATABASE '+name+' OWNER ton_mainnet_migrator;')
    migration={**common,'databases':{kind:{'host':'/var/run/postgresql','database':name,'user':'ton_mainnet_migrator'} for kind,name in names.items()}}
    save(FOLDER/'migrator.json',js(migration),'ton_mainnet_migrator')
    run('runuser','-u','ton_mainnet_migrator','--','node',str(release/'services/ton/provision.mjs'),str(FOLDER/'migrator.json'))
    hba=Path(sql('SHOW hba_file'));ident=Path(sql('SHOW ident_file'))
    marker='# blackchin-ton-mainnet'
    if marker not in ident.read_text():save(ident,ident.read_text()+'\n'+marker+'\nblackchin_ton_review blackchin-authority-review ton_mainnet_reviewer\nblackchin_ton_review blackchin-authority-review ton_mainnet_authority\n',group='postgres',mode=0o640,replace=True)
    if marker not in hba.read_text():save(hba,marker+'\nlocal blackchin_ton_mainnet ton_mainnet_reviewer peer map=blackchin_ton_review\nlocal blackchin_ton_mainnet_authority ton_mainnet_authority peer map=blackchin_ton_review\n'+hba.read_text(),group='postgres',mode=0o640,replace=True)
    sql('SELECT pg_reload_conf();')
    for name in ('bridge','authorization','setup','signer-transport','authority-transport','webhooks'):save(FOLDER/(name+'.key'),secrets.token_hex(32)+'\n',transport_group(name))
    # Private signer key is shared only by worker and signer via dedicated group.
    # Every transport/authorization key has its own two-party Unix group.
    if not (FOLDER/'authority-private.pem').exists():
        run('node','--input-type=module','-e',"import{generateKeyPairSync}from'node:crypto';import{writeFileSync}from'node:fs';const p=generateKeyPairSync('ed25519');writeFileSync(process.argv[1],p.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});writeFileSync(process.argv[2],p.publicKey.export({type:'spki',format:'pem'}),{mode:0o640,flag:'wx'});",str(FOLDER/'authority-private.pem'),str(FOLDER/'authority-public.pem'))
        os.chown(FOLDER/'authority-private.pem',0,pwd.getpwnam('blackchin-authority-review').pw_gid);(FOLDER/'authority-private.pem').chmod(0o640)
        os.chown(FOLDER/'authority-public.pem',0,grp.getgrnam('blackchin-ton-readers').gr_gid)
    module = runpy.run_path(str(Path(__file__).with_name('bootstrap-ton-vault.py')))
    if (FOLDER / 'vault/agent.hcl').exists():
        module['verify_agent']()
    else:
        token = getpass.getpass('Vault administrator token (hidden, TON identity only): ')
        try:
            module['bootstrap'](token)
        finally:
            token = None
    database=lambda kind,role:{'host':'/var/run/postgresql','database':names[kind],'user':'ton_mainnet_'+role,'roleKind':role}
    api={**common,'database':database('business','api'),'port':3500,'executionEnabled':True,'withdrawalsEnabled':True,'bridgeKeyFile':str(FOLDER/'bridge.key'),'setupProofKeyFile':str(FOLDER/'setup.key'),'webhookKeyFile':str(FOLDER/'webhooks.key')}
    worker={**api,'database':database('business','worker'),'signerUrl':'http://127.0.0.1:3502/','authorityUrl':'http://127.0.0.1:3503/','signerKeyFile':str(FOLDER/'signer-transport.key'),'authorityKeyFile':str(FOLDER/'authority-transport.key'),'authorizationKeyFile':str(FOLDER/'authorization.key')}
    signer={**common,'database':database('signer','signer'),'port':3502,'transportKeyFile':str(FOLDER/'signer-transport.key'),'authorityPublicKeyFile':str(FOLDER/'authority-public.pem'),'vaultAddress':'http://127.0.0.1:8200','vaultTokenFile':'/run/blackchin-ton-mainnet/vault-token','vaultKeyName':'blackchin-ton-mainnet'}
    for kind,config in [('api',api),('worker',worker),('signer',signer)]:save(FOLDER/(kind+'.json'),js(config),'ton_mainnet_'+kind)
    walwel={line.split('=',1)[0]:line.split('=',1)[1].strip().strip('"\'') for line in Path('/etc/walwel/api.env').read_text().splitlines() if '=' in line and not line.startswith('#')}
    tenant=walwel.get('WALWEL_TENANT_ID');proof=Path(walwel.get('WALWEL_AUTHORITY_PROOF_KEY_FILE','/etc/walwel/authority-proof.key'))
    if not re.fullmatch('[1-9][0-9]*',tenant or ''):raise RuntimeError('Existing Walwel tenant required')
    save(FOLDER/'walwel-proof.key',proof.read_bytes(),'blackchin-authority-review')
    review={**common,'database':database('authority','authority'),'businessDatabase':database('business','reviewer'),'port':3503,'privateKeyFile':str(FOLDER/'authority-private.pem'),'transportKeyFile':str(FOLDER/'authority-transport.key'),'authorizationKeyFile':str(FOLDER/'authorization.key'),'setupProofKeyFile':str(FOLDER/'setup.key'),'walwelTransferTenantId':tenant,'walwelTransferProofKeyFile':str(FOLDER/'walwel-proof.key')}
    save(FOLDER/'review.json',js({'networks':[review]}),'blackchin-authority-review')
    save(FOLDER/'bridge.json',js({'networks':[{'networkId':'ton-mainnet','url':'http://127.0.0.1:3500/','keyFile':str(FOLDER/'bridge.key'),'authorizationKeyFile':str(FOLDER/'authorization.key')}]}),'blackchin-ton-readers')
    # Seed only the officially identified token; do not enable any tenant policy.
    save(FOLDER/'catalog.json',js({**common,'database':database('business','reviewer')}),'blackchin-authority-review')
    run('runuser','-u','blackchin-authority-review','--','node',str(release/'services/ton/check.mjs'),'--catalog',str(FOLDER/'catalog.json'))
    if not args.activate:print('TON prepared. No shared service changed. Use --activate for controlled activation.');return
    verify_sources()
    overrides={};original_site=SITE.read_bytes();started=[]
    try:
        for unit,files in [('blackchin-api',API_FILES),(PRIVATE,('scripts/dashboard-authority-review-server.mjs',)),('walwel-api',('apps/walwel/server/multichain.mjs','apps/walwel/shared/networks.mjs','src/core/networks/ton-address.js','src/infrastructure/security/walwel-transfer-proof.js'))]:
            target=overlay(unit,release,files);drop=Path('/etc/systemd/system')/(unit+'.service.d/zzzzzzzzzz-ton.conf');overrides[drop]=drop.read_bytes() if drop.exists() else None
            extra='Environment=TON_BRIDGE_CONFIG_FILE='+str(FOLDER/'bridge.json')+'\n' if unit=='blackchin-api' else 'Environment=TON_REVIEW_CONFIG_FILE='+str(FOLDER/'review.json')+'\n' if unit==PRIVATE else ''
            save(drop,'[Service]\nWorkingDirectory='+str(target)+'\n'+extra,mode=0o644,replace=True)
        for unit,app,user in [('blackchin-web','wallet-web','blackchin-web'),('walwel-web','walwel','walwel-web')]:
            target=release/'apps'/app;cache=target/'.next/cache';cache.mkdir(parents=True,exist_ok=True);account=pwd.getpwnam(user);os.chown(cache,account.pw_uid,account.pw_gid);cache.chmod(0o750)
            drop=Path('/etc/systemd/system')/(unit+'.service.d/zzzzzzzzzz-ton.conf');overrides[drop]=drop.read_bytes() if drop.exists() else None
            save(drop,'[Service]\nWorkingDirectory='+str(target)+'\nReadWritePaths=\nReadWritePaths='+str(cache)+'\n',mode=0o644,replace=True)
        text=original_site.decode();route='    location ^~ /api/v1/dashboard/ton-review/ {\n        proxy_pass http://127.0.0.1:3002;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-Proto https;\n    }\n'
        if '/api/v1/dashboard/ton-review/' not in text:
            position=text.find('location ^~ /api/v1/dashboard/tron-review/')
            if position<0:raise RuntimeError('Expected existing HTTPS review route missing')
            text=text[:position]+route+text[position:]
        save(SITE,text,mode=0o644,replace=True);run('nginx','-t')
        for kind in ('api','worker','signer'):
            unit='blackchin-ton-'+kind;path=Path('/etc/systemd/system')/(unit+'.service')
            save(path,'[Unit]\nDescription=BLACKCHIN isolated TON '+kind+'\nAfter=network-online.target postgresql.service\n[Service]\nUser=ton_mainnet_'+kind+'\nGroup=ton_mainnet_'+kind+'\nWorkingDirectory='+str(release)+'\nEnvironment=TON_CONFIG_FILE='+str(FOLDER/(kind+'.json'))+'\nExecStart=/usr/bin/node services/ton/runtime.mjs '+kind+'\nRestart=on-failure\nRestartSec=5\nTimeoutStopSec=75\nNoNewPrivileges=true\nProtectSystem=strict\nProtectHome=true\nPrivateTmp=true\nUMask=0077\nLimitCORE=0\nMemoryMax=320M\n[Install]\nWantedBy=multi-user.target\n',mode=0o644)
        run('systemctl','daemon-reload');run('systemctl','restart','blackchin-api',PRIVATE,'walwel-api',timeout=90)
        for kind in ('signer','api','worker'):run('systemctl','start','blackchin-ton-'+kind);started.append('blackchin-ton-'+kind)
        for _ in range(60):
            check=subprocess.run(['node',str(release/'services/ton/check.mjs'),'--health',str(FOLDER/'api.json')],capture_output=True,timeout=25)
            if check.returncode==0:break
            time.sleep(2)
        else:raise RuntimeError('TON authenticated readiness failed')
        run('systemctl','restart','blackchin-web','walwel-web',timeout=90);run('systemctl','reload','nginx')
        for url in ('http://127.0.0.1:3000/health/ready','http://127.0.0.1:3001/login','http://127.0.0.1:3103/','https://91.239.211.189/login','https://91.239.211.189:9443/'):wait(url)
        run('systemctl','is-active','--quiet',*SHARED,*started);run('systemctl','enable',*started)
        print('TON Mainnet, shared dashboard and Walwel activated. Policies remain frozen until configured. No wallet or payment created.')
    except BaseException:
        for unit in started:subprocess.run(['systemctl','stop',unit],check=False)
        for path,data in overrides.items():
            if data is None:path.unlink(missing_ok=True)
            else:save(path,data,mode=0o644,replace=True)
        save(SITE,original_site,mode=0o644,replace=True);run('systemctl','daemon-reload');run('nginx','-t');run('systemctl','restart',*SHARED,timeout=120);run('systemctl','reload','nginx')
        raise RuntimeError('TON activation rolled back. Existing keys/databases and all evidence preserved.') from None

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('artifact');parser.add_argument('commit');parser.add_argument('sha256');parser.add_argument('--activate',action='store_true');args=parser.parse_args()
    try:main(args)
    except Exception as error:raise SystemExit('TON deployment stopped: '+str(error)) from None
