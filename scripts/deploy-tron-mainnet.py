#!/usr/bin/env python3
"""First activation of isolated TRON services; existing networks keep their identities."""
import argparse
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import secrets
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time
import urllib.request
import urllib.error

NETWORK='tron-mainnet'
GENESIS='00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc'
BASE=Path('/etc/blackchin-tron')
FOLDER=BASE/'tron_mainnet'
BRIDGE=BASE/'bridge.json'
REVIEW=BASE/'review.json'
PRIVATE='blackchin-dashboard-authority-review.service'
UNITS=('blackchin-tron-api.service','blackchin-tron-worker.service','blackchin-tron-signer.service')
SITE=Path('/etc/nginx/sites-available/blackchin-ip.conf')
API_FILES=('src/api/server.js','src/api/routes/dashboard.routes.js','src/api/routes/evm.routes.js','src/api/routes/tron.routes.js','src/infrastructure/security/tron-bridge.js')

def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)
def cwd(unit):return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)
def protected(path):
 if path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o007:raise RuntimeError('Unsafe protected file: '+str(path))
 return path.read_bytes(),path.stat()

def read_trongrid_env(path):
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
 try:
  meta=os.fstat(fd)
  if not stat.S_ISREG(meta.st_mode) or meta.st_uid!=0 or meta.st_gid!=0 or meta.st_mode&0o077 or meta.st_size>4096:raise RuntimeError('TronGrid environment must be a root-only regular file.')
  with os.fdopen(fd,'r',encoding='utf-8') as stream:
   fd=None
   lines=[line.strip() for line in stream.read(4097).splitlines() if line.strip() and not line.lstrip().startswith('#')]
  if len(lines)!=1 or not lines[0].startswith('TRONGRID_API_KEY='):raise RuntimeError('TronGrid environment must contain exactly one TRONGRID_API_KEY entry.')
  value=lines[0].partition('=')[2]
  if not re.fullmatch('[A-Za-z0-9_-]{16,256}',value):raise RuntimeError('Invalid TronGrid API key format in protected environment.')
  return value
 finally:
  if fd is not None:os.close(fd)
def public_file(path):
 if path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o022:raise RuntimeError('Unsafe public configuration file: '+str(path))
 return path.read_bytes(),path.stat()
def verify_existing_sources(previous,runtime,private=False):
 if private:
  name='scripts/dashboard-authority-review-server.mjs';new=(runtime/name).read_text()
  start=new.index('let tronReview=null;');end=new.index('const app=createUnifiedAuthorityReviewServer',start)
  new=(new[:start]+new[end:]).replace('await tronReview?.close();','')
  if new!=(previous/name).read_text():raise RuntimeError('Unexpected private identity source difference; preserved.')
  return
 for name in ('src/api/server.js','src/api/routes/dashboard.routes.js','src/api/routes/evm.routes.js'):
  new=(runtime/name).read_text()
  new=re.sub(r"import \{[^\n]*[Tt]ron[^\n]*\n",'',new)
  new=re.sub(r"\n  register(?:TronAuthorization|DashboardTronRoutes)\(app[^\n]*;",'',new)
  new=new.replace("(request.params.networkId==='tron-mainnet'?tronBridge:evmBridge)",'evmBridge')
  if new!=(previous/name).read_text():raise RuntimeError('Unexpected existing API source difference: '+name)
def save(path,data,group='root',mode=0o640):
 if isinstance(data,str):data=data.encode()
 path.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
 fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
 with os.fdopen(fd,'wb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
 os.chown(path,0,pwd.getpwnam(group).pw_gid)
def replace(path,data,stat):
 temporary=path.with_name(path.name+'.tron-'+str(os.getpid()));save(temporary,data,mode=stat.st_mode&0o777);os.chown(temporary,stat.st_uid,stat.st_gid);temporary.replace(path)
def sql(statement):return run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_tron_mainnet',input=statement,capture_output=True,text=True).stdout.strip()
def install(artifact,commit,expected):
 target=Path('/opt/blackchin-tron/releases')/commit;target.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
 if target.exists():
  if target.is_symlink() or target.stat().st_uid!=0 or target.stat().st_mode&0o022 or (target/'DEPLOYED_COMMIT').read_text().strip()!=commit:raise RuntimeError('Unexpected existing TRON release.')
  return target
 with tempfile.TemporaryDirectory(prefix='.tron-',dir=target.parent) as temp:
  stage=Path(temp)/'release';stage.mkdir(mode=0o755)
  with tempfile.TemporaryFile(dir=temp) as snapshot:
   with artifact.open('rb') as original:shutil.copyfileobj(original,snapshot)
   snapshot.seek(0)
   if hashlib.file_digest(snapshot,'sha256').hexdigest()!=expected:raise RuntimeError('TRON artifact checksum mismatch.')
   snapshot.seek(0)
   with tarfile.open(fileobj=snapshot,mode='r:gz') as archive:
    members=archive.getmembers()
    if sum(m.size for m in members)>800*1024**2:raise RuntimeError('Unexpected artifact size.')
    for member in members:
     parts=Path(member.name).parts
     if Path(member.name).is_absolute() or '..' in parts or '\\' in member.name or parts and parts[0] not in ('services','src','scripts','infra','package.json','package-lock.json','DEPLOYED_COMMIT') or not(member.isfile() or member.isdir() or member.issym()):raise RuntimeError('Unexpected artifact entry.')
    archive.extractall(stage,filter='data')
  if (stage/'DEPLOYED_COMMIT').read_text().strip()!=commit:raise RuntimeError('Artifact commit mismatch.')
  for path in [stage,*stage.rglob('*')]:
   if not path.is_symlink():path.chmod(0o755 if path.is_dir() or path.stat().st_mode&0o111 else 0o644)
  stage.rename(target)
 return target
def node(runtime,code,user=None,config=None):
 args=(['runuser','-u',user,'--'] if user else [])+['env']+(['TRON_CONFIG_FILE='+str(config)] if config else [])+['/usr/bin/node','--input-type=module','-e',code]
 return json.loads(run(*args,capture_output=True,text=True,timeout=180).stdout)
def clone(previous,target,runtime,files):
 if target.exists():raise RuntimeError('Existing integration release preserved.')
 if previous.parent!=Path('/opt/blackchin-production/releases') or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected existing core runtime.')
 if (previous/'package-lock.json').read_bytes()!=(runtime/'package-lock.json').read_bytes():raise RuntimeError('Core dependency lock mismatch.')
 with tempfile.TemporaryDirectory(prefix='.tron-core-',dir=target.parent) as temp:
  stage=Path(temp)/'release';shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
  if (stage/'services/tron').exists():raise RuntimeError('Existing TRON runtime in core release preserved.')
  shutil.copytree(runtime/'services/tron',stage/'services/tron',copy_function=os.link,symlinks=True)
  for name in files:
   path=stage/name;path.parent.mkdir(parents=True,exist_ok=True);replacement=path.with_name(path.name+'.replace');shutil.copyfile(runtime/name,replacement);replacement.chmod(0o644);replacement.replace(path)
  stage.chmod(0o755);stage.rename(target)
def service(runtime,kind):
 role='tron_mainnet_'+kind;entry={'api':'server.mjs','worker':'worker.mjs','signer':'signer-server.mjs'}[kind]
 return f'''[Unit]
Description=BLACKCHIN isolated TRON {kind}
After=network-online.target postgresql.service blackchin-tron-mainnet-vault-agent.service
[Service]
Type=simple
User={role}
Group={role}
WorkingDirectory={runtime}
Environment=TRON_CONFIG_FILE={FOLDER}/{kind}.json
ExecStart=/usr/bin/node services/tron/{entry}
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
[Install]
WantedBy=multi-user.target
'''

def wait_http_ready(url,require_ready=False,timeout=180):
 deadline=time.monotonic()+timeout
 last='not reachable'
 while time.monotonic()<deadline:
  try:
   with urllib.request.urlopen(url,timeout=10) as response:
    if response.status==200 and (not require_ready or json.load(response).get('ready') is True):return
    last='not ready'
  except urllib.error.HTTPError as error:
   if error.code not in (429,500,502,503,504):raise RuntimeError('Readiness returned HTTP '+str(error.code)) from None
   last='HTTP '+str(error.code)
  except (urllib.error.URLError,TimeoutError,ConnectionError):last='not reachable'
  print('Waiting for '+('core readiness' if require_ready else 'HTTPS dashboard')+' ('+last+').',flush=True)
  time.sleep(3)
 raise RuntimeError('Readiness deadline exceeded: '+last)

def resume_prepared(args,artifact,ui):
 # Resume only the completed preparation left by activation rollback. Never
 # provision databases, rotate keys, seed assets or advance scanner evidence.
 if BASE.is_symlink() or BASE.stat().st_uid!=0 or BASE.stat().st_mode&0o022:raise RuntimeError('Unsafe TRON configuration directory.')
 runtime=Path('/opt/blackchin-tron/releases')/args.commit
 if not runtime.is_dir():raise RuntimeError('Prepared TRON runtime is missing.')
 runtime=install(artifact,args.commit,args.runtime_sha)
 for unit in ('blackchin-api','blackchin-web',PRIVATE,'vault','blackchin-tron-mainnet-vault-agent'):
  run('systemctl','is-active','--quiet',unit)
 for unit in UNITS:
  state=run('systemctl','show',unit,'-p','ActiveState','--value',text=True,capture_output=True).stdout.strip()
  if state not in ('inactive','failed'):raise RuntimeError('Resume requires stopped TRON services.')
 key=read_trongrid_env(BASE/'trongrid.env')
 if protected(BASE/'bootstrap-rpc.key')[0].decode().strip()!=key:raise RuntimeError('TronGrid credential mismatch; preserved.')
 for kind,port in (('api',3400),('worker',3401),('signer',3402)):
  path=FOLDER/(kind+'.json');config=json.loads(public_file(path)[0])
  expected={'host':'/var/run/postgresql','database':'blackchin_tron_mainnet'+('_signer' if kind=='signer' else ''),'user':'tron_mainnet_'+kind}
  if config.get('networkId')!=NETWORK or config.get('genesisHash')!=GENESIS or config.get('port')!=port or config.get('database')!=expected:raise RuntimeError('Unexpected prepared TRON configuration: '+kind)
  if kind!='signer' and protected(FOLDER/kind/'rpc.key')[0].decode().strip()!=key:raise RuntimeError('Prepared RPC credential mismatch; preserved.')
  unit=Path('/etc/systemd/system')/('blackchin-tron-'+kind+'.service')
  if public_file(unit)[0].decode()!=service(runtime,kind):raise RuntimeError('Unexpected prepared TRON unit: '+kind)
 key=None
 registry=json.loads(protected(BRIDGE)[0]).get('networks',[])
 reviews=json.loads(protected(REVIEW)[0]).get('networks',[])
 if len(registry)!=1 or registry[0].get('networkId')!=NETWORK or registry[0].get('url')!='http://127.0.0.1:3400/' or len(reviews)!=1 or reviews[0].get('networkId')!=NETWORK or reviews[0].get('port')!=3403:raise RuntimeError('Unexpected prepared TRON registries.')
 for version,name in ((1,'business.sql'),(2,'002_network_usd_policy.sql')):
  if sql('SELECT checksum FROM tron_schema_migrations WHERE version='+str(version)+';')!=hashlib.sha256((runtime/'services/tron/sql'/name).read_bytes()).hexdigest():raise RuntimeError('Prepared TRON migration checksum mismatch.')
 previous_api=cwd('blackchin-api');previous_private=cwd(PRIVATE)
 verify_existing_sources(previous_api,runtime);verify_existing_sources(previous_private,runtime,private=True)
 target_api=previous_api.parent/(args.commit+'-tron-api');target_private=previous_private.parent/(args.commit+'-tron-private')
 for previous,target,files in ((previous_api,target_api,API_FILES),(previous_private,target_private,('scripts/dashboard-authority-review-server.mjs',))):
  if target.is_symlink() or not target.is_dir() or target.stat().st_uid!=0 or target.stat().st_mode&0o022:raise RuntimeError('Unsafe prepared integration release.')
  if (target/'package-lock.json').read_bytes()!=(previous/'package-lock.json').read_bytes():raise RuntimeError('Prepared integration dependencies changed.')
  for name in files:
   if public_file(target/name)[0]!=(runtime/name).read_bytes():raise RuntimeError('Prepared integration source mismatch: '+name)
  if (target/'services/tron').is_symlink() or not(target/'services/tron').is_dir():raise RuntimeError('Prepared TRON modules missing.')
 print('Prepared TRON identities, credentials, migrations and integration verified. Resuming activation without provisioning.',flush=True)
 activate_prepared(args,runtime,ui,previous_api,previous_private,target_api,target_private)
def main(args):
 if not args.activate:
  print('Plan: isolated TRON databases, dedicated Vault identity, TRX/USDT, private second-admin review, USD policy, scanner, webhooks and shared UI. Existing TronGrid API key and a Vault administrator token are entered only on the VPS. No wallet/payment is created.');return
 if os.geteuid()!=0:raise RuntimeError('Run --activate with sudo.')
 if not re.fullmatch('[a-f0-9]{40}',args.commit) or any(not re.fullmatch('[a-f0-9]{64}',v) for v in (args.runtime_sha,args.ui_sha)):raise RuntimeError('Exact artifact identities required.')
 lock=os.open('/run/lock/blackchin-tron-deploy.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600);fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
 scripts=Path(__file__).resolve().parent
 artifact=scripts.parent/'dist'/('blackchin-tron-'+args.commit+'.tar.gz');ui=scripts.parent/'dist'/('dashboard-ui-'+args.commit+'.tar.gz')
 for path,sha in ((artifact,args.runtime_sha),(ui,args.ui_sha)):
  with path.open('rb') as stream:
   if hashlib.file_digest(stream,'sha256').hexdigest()!=sha:raise RuntimeError('Artifact checksum mismatch.')
 if (BASE/'deployment.json').exists():raise RuntimeError('TRON has already been deployed. Existing identities are preserved; use a reviewed upgrade path.')
 if args.resume:return resume_prepared(args,artifact,ui)
 for path in (BRIDGE,REVIEW,FOLDER/'api.json',FOLDER/'worker.json',FOLDER/'signer.json',*[Path('/etc/systemd/system')/u for u in UNITS]):
  if path.exists() or path.is_symlink():raise RuntimeError('Existing TRON configuration preserved: '+str(path))
 for unit in ('blackchin-api','blackchin-web',PRIVATE,'vault'):run('systemctl','is-active','--quiet',unit)
 runtime=install(artifact,args.commit,args.runtime_sha)
 verify_existing_sources(cwd('blackchin-api'),runtime)
 verify_existing_sources(cwd(PRIVATE),runtime,private=True)
 BASE.mkdir(mode=0o755,exist_ok=True)
 if BASE.is_symlink() or BASE.stat().st_uid!=0 or BASE.stat().st_mode&0o022:raise RuntimeError('Unsafe TRON configuration directory.')
 bootstrap=BASE/'bootstrap-rpc.key'
 env_path=BASE/'trongrid.env'
 if env_path.exists() or env_path.is_symlink():
  value=read_trongrid_env(env_path)
  if bootstrap.exists() or bootstrap.is_symlink():
   if protected(bootstrap)[0].decode().strip()!=value:raise RuntimeError('Existing TronGrid credentials differ; preserved. Review configuration before activation.')
  else:save(bootstrap,value+'\n',mode=0o600)
  value=None
  print('Using protected TronGrid environment: '+str(env_path),flush=True)
 if not bootstrap.exists():
  value=getpass.getpass('TronGrid production API key (hidden): ').strip()
  if not re.fullmatch('[A-Za-z0-9_-]{16,256}',value):raise RuntimeError('A TronGrid API key is required. No wallet services changed.')
  save(bootstrap,value+'\n',mode=0o600);value=None
 key=protected(bootstrap)[0]
 verify="import{readFileSync}from'node:fs';import{createTronRpc}from'"+str(runtime/'services/tron/execution-rpc.mjs')+"';const r=createTronRpc({url:'https://api.trongrid.io/',genesisBlockId:'"+GENESIS+"',apiKey:readFileSync('"+str(bootstrap)+"','utf8').trim()});await r.verifyNetworkIdentity();const token=await r.inspectToken('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');if(token.symbol!=='USDT'||token.decimals!==6||!await r.probeTokenLogs())throw Error('USDT verification failed');console.log(JSON.stringify({height:await r.finalizedHeight(),token}));"
 verified=node(runtime,verify)
 prepare=runpy.run_path(str(runtime/'scripts/prepare-tron-host.py'))['prepare'];prepare.__globals__.update(RELEASE=runtime,COMMIT=args.commit);prepare()
 vault=runpy.run_path(str(runtime/'scripts/bootstrap-tron-vault.py'))
 token=getpass.getpass('Vault administrator token (hidden; used only for the new TRON identity): ').strip()
 try:vault['bootstrap'](token)
 finally:token=None
 runpy.run_path(str(runtime/'scripts/connect-tron-review.py'))['prepare']()
 for kind,group in [('api','tron_mainnet_api'),('worker','tron_mainnet_worker'),('signer','tron_mainnet_signer'),('review','blackchin-authority-review')]:
  folder=FOLDER/kind;folder.mkdir(mode=0o750);os.chown(folder,0,pwd.getpwnam(group).pw_gid)
 core=BASE/'core';core.mkdir(mode=0o750);os.chown(core,0,pwd.getpwnam('blackchin').pw_gid)
 def copies(names):
  value=secrets.token_hex(32)+'\n'
  for name,group in names:save(FOLDER/name,value,group)
 copies([('api/bridge.key','tron_mainnet_api'),('core-bridge.key','blackchin')])
 # Move core-facing keys beneath a directory readable by the core API identity.
 (FOLDER/'core-bridge.key').replace(core/'bridge.key')
 copies([('worker/authorization.key','tron_mainnet_worker'),('review/authorization.key','blackchin-authority-review'),('core-authorization.key','blackchin')]);(FOLDER/'core-authorization.key').replace(core/'authorization.key')
 copies([('worker/signer.key','tron_mainnet_worker'),('signer/transport.key','tron_mainnet_signer')])
 copies([('worker/authority.key','tron_mainnet_worker'),('review/transport.key','blackchin-authority-review')])
 copies([('api/setup-proof.key','tron_mainnet_api'),('review/setup-proof.key','blackchin-authority-review')])
 copies([('api/webhook.key','tron_mainnet_api'),('worker/webhook.key','tron_mainnet_worker')])
 for kind,group in [('api','tron_mainnet_api'),('worker','tron_mainnet_worker'),('review','blackchin-authority-review')]:save(FOLDER/kind/'rpc.key',key,group)
 private=run('openssl','genpkey','-algorithm','ED25519',capture_output=True).stdout;public=run('openssl','pkey','-pubout',input=private,capture_output=True).stdout
 save(FOLDER/'review/authority-private.pem',private,'blackchin-authority-review');save(FOLDER/'signer/authority-public.pem',public,'tron_mainnet_signer');private=None
 def database(kind):return {'host':'/var/run/postgresql','database':'blackchin_tron_mainnet'+('_'+kind if kind in ('signer','authority') else ''),'user':'tron_mainnet_'+kind}
 # Wallet tables are still empty; choose the initial cursor after interactive
 # provisioning so waiting for administrator input cannot create a large backlog.
 if sql('SELECT (SELECT count(*) FROM tron_accounts)+(SELECT count(*) FROM tron_roots)+(SELECT count(*) FROM tron_withdrawals);')!='0':raise RuntimeError('Initial TRON wallet tables are unexpectedly populated; preserved.')
 fresh="import{readFileSync}from'node:fs';import{createTronReader}from'"+str(runtime/'services/tron/rpc.mjs')+"';const r=createTronReader({url:'https://api.trongrid.io/',genesisBlockId:'"+GENESIS+"',apiKey:readFileSync('"+str(bootstrap)+"','utf8').trim()});console.log(JSON.stringify({height:await r.finalizedHeight()}));"
 verified['height']=node(runtime,fresh)['height']
 common={'networkId':NETWORK,'rpcUrl':'https://api.trongrid.io/','genesisHash':GENESIS,'scannerStartHeight':verified['height'],'nativeTraceMode':'direct-only','policyMode':'network-usd','withdrawalsEnabled':True}
 api={**common,'port':3400,'database':database('api'),'executionEnabled':True,'autoTenantSetup':True,'setupProofKeyFile':str(FOLDER/'api/setup-proof.key'),'bridgeKeyFile':str(FOLDER/'api/bridge.key'),'webhookKeyFile':str(FOLDER/'api/webhook.key'),'rpcKeyFile':str(FOLDER/'api/rpc.key')}
 worker={**common,'port':3401,'database':database('worker'),'scannerBatchSize':10,'signerUrl':'http://127.0.0.1:3402/','authorityUrl':'http://127.0.0.1:3403/','coreUrl':'http://127.0.0.1:3000/','rpcKeyFile':str(FOLDER/'worker/rpc.key')}
 for name in ('signer','authority','authorization','webhook'):worker[name+'KeyFile']=str(FOLDER/'worker'/(name+'.key'))
 signer={**common,'port':3402,'database':database('signer'),'vaultAddress':'http://127.0.0.1:8200','vaultKeyName':'blackchin-tron-mainnet','vaultTokenFile':'/run/blackchin-tron-mainnet/vault-token','authorityPublicKeyFile':str(FOLDER/'signer/authority-public.pem'),'transportKeyFile':str(FOLDER/'signer/transport.key')}
 review={**common,'port':3403,'database':database('authority'),'businessDatabase':database('reviewer'),'privateKeyFile':str(FOLDER/'review/authority-private.pem'),'transportKeyFile':str(FOLDER/'review/transport.key'),'rpcKeyFile':str(FOLDER/'review/rpc.key'),'autoTenantSetup':True,'setupProofKeyFile':str(FOLDER/'review/setup-proof.key'),'authorizationKeyFile':str(FOLDER/'review/authorization.key')}
 for kind,value in [('api',api),('worker',worker),('signer',signer)]:save(FOLDER/(kind+'.json'),json.dumps(value,indent=2)+'\n','tron_mainnet_'+kind)
 save(REVIEW,json.dumps({'networks':[review]},indent=2)+'\n','blackchin-authority-review')
 save(BRIDGE,json.dumps({'networks':[{'networkId':NETWORK,'url':'http://127.0.0.1:3400/','keyFile':str(core/'bridge.key'),'authorizationKeyFile':str(core/'authorization.key')}]},indent=2)+'\n','blackchin')
 for version,name in [(1,'business.sql'),(2,'002_network_usd_policy.sql')]:
  if sql('SELECT checksum FROM tron_schema_migrations WHERE version='+str(version)+';')!=hashlib.sha256((runtime/'services/tron/sql'/name).read_bytes()).hexdigest():raise RuntimeError('TRON migration checksum mismatch.')
 # Install only the verified token under the restricted reviewer identity.
 catalog="import pg from'"+str(runtime/'services/tron/node_modules/pg/lib/index.js')+"';const db=new pg.Pool("+json.dumps(database('reviewer'))+");try{await db.query('BEGIN');await db.query(\"INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20','USDT',6,$3,$4,true)\",['tron-mainnet','tron-mainnet:trc20:'+"+json.dumps(verified['token']['contract'])+","+json.dumps(verified['token']['contract'])+","+json.dumps(verified['token']['codeHash'])+"]);await db.query(\"INSERT INTO tron_audit(network_id,actor,event,details) VALUES('tron-mainnet','deployment','asset.configured',$1::jsonb)\",[JSON.stringify({symbol:'USDT',source:'https://tether.to/en/supported-protocols/'})]);await db.query('COMMIT');console.log('{}');}finally{await db.end();}"
 node(runtime,catalog,user='blackchin-authority-review')
 previous_api=cwd('blackchin-api');previous_private=cwd(PRIVATE)
 verify_existing_sources(previous_api,runtime);verify_existing_sources(previous_private,runtime,private=True)
 target_api=previous_api.parent/(args.commit+'-tron-api');target_private=previous_private.parent/(args.commit+'-tron-private')
 clone(previous_api,target_api,runtime,API_FILES);clone(previous_private,target_private,runtime,('scripts/dashboard-authority-review-server.mjs',))
 activate_prepared(args,runtime,ui,previous_api,previous_private,target_api,target_private)

def activate_prepared(args,runtime,ui,previous_api,previous_private,target_api,target_private):
 drops=[Path('/etc/systemd/system/blackchin-api.service.d/99-tron.conf'),Path('/etc/systemd/system')/(PRIVATE+'.d/99-tron.conf')]
 if any(path.exists() for path in drops):raise RuntimeError('Existing TRON integration override preserved.')
 nginx=public_file(SITE);needle=b'    location ^~ /api/v1/ {'
 if nginx[0].count(needle)!=1 or b'/api/v1/dashboard/tron-review/' in nginx[0]:raise RuntimeError('Unexpected nginx routing; preserved.')
 backup=Path('/var/backups/blackchin')/('tron-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime()));backup.mkdir(mode=0o700,parents=True);save(backup/'nginx-site',nginx[0],mode=0o600)
 try:
  for kind,unit in zip(('api','worker','signer'),UNITS):
   path=Path('/etc/systemd/system')/unit;content=service(runtime,kind)
   if path.exists() or path.is_symlink():
    if public_file(path)[0].decode()!=content:raise RuntimeError('Existing TRON service differs; preserved.')
   else:save(path,content,mode=0o644)
  save(drops[0],'[Service]\nWorkingDirectory='+str(target_api)+'\nEnvironment=TRON_BRIDGE_CONFIG_FILE='+str(BRIDGE)+'\n',mode=0o644)
  save(drops[1],'[Service]\nWorkingDirectory='+str(target_private)+'\nEnvironment=TRON_REVIEW_CONFIG_FILE='+str(REVIEW)+'\n',mode=0o644)
  snippet=b'    location ^~ /api/v1/dashboard/tron-review/ {\n        proxy_pass http://127.0.0.1:3002;\n        proxy_http_version 1.1;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-Proto https;\n        proxy_set_header X-Forwarded-For $remote_addr;\n        proxy_set_header Connection "";\n        proxy_cache off;\n    }\n'
  replace(SITE,nginx[0].replace(needle,snippet+needle),nginx[1]);run('nginx','-t');run('systemctl','daemon-reload');run('systemctl','restart','blackchin-api',PRIVATE,timeout=60);run('systemctl','start',*UNITS,timeout=60)
  if cwd('blackchin-api')!=target_api or cwd(PRIVATE)!=target_private:raise RuntimeError('TRON integration overrides did not apply.')
  probe="import{tronBridge}from'"+str(target_api/'src/infrastructure/security/tron-bridge.js')+"';console.log(JSON.stringify(await tronBridge('tron-mainnet',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{})));"
  deadline=time.monotonic()+600
  while time.monotonic()<deadline:
   try:
    result=json.loads(run('runuser','-u','blackchin','--','env','TRON_BRIDGE_CONFIG_FILE='+str(BRIDGE),'/usr/bin/node','--input-type=module','-e',probe,capture_output=True,text=True,timeout=45).stdout)
    if result.get('executionReady') is True and result.get('policyMode')=='network-usd' and all(row['status']=='ok' for row in result['workers']):break
   except Exception:pass
   print('Waiting for TRON custody, scanner and execution readiness.',flush=True)
   time.sleep(3)
  else:raise RuntimeError('TRON services did not become ready.')
  run('systemctl','reload','nginx');run('systemctl','enable',*UNITS)
  wait_http_ready('http://127.0.0.1:3000/health/ready',require_ready=True)
  wait_http_ready('https://91.239.211.189/login')
 except BaseException:
  subprocess.run(['systemctl','stop',*UNITS],cwd='/',timeout=60)
  for path in drops:path.unlink(missing_ok=True)
  replace(SITE,*nginx);subprocess.run(['systemctl','daemon-reload'],cwd='/');subprocess.run(['systemctl','restart','blackchin-api',PRIVATE],cwd='/',timeout=60);subprocess.run(['systemctl','reload','nginx'],cwd='/')
  print('Activation stopped. Previous API/private-review routes restored. TRON keys, databases and audit evidence preserved for inspection.');raise
 save(BASE/'deployment.json',json.dumps({'commit':args.commit,'runtime':str(runtime),'networkId':NETWORK})+'\n',mode=0o600)
 run('python3',str(runtime/'scripts/deploy-dashboard-ui.py'),str(ui),args.commit,args.ui_sha,'--activate')
 print('TRON Mainnet API, private custody/review, scanner, USD policy, webhooks and shared dashboard are active. No HD root or payment created. Configure the tenant policy and approved destinations in TRON Security before sending.')

if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('commit');parser.add_argument('runtime_sha');parser.add_argument('ui_sha');parser.add_argument('--activate',action='store_true');parser.add_argument('--resume',action='store_true')
 try:main(parser.parse_args())
 except subprocess.CalledProcessError:raise SystemExit('TRON deployment stopped by a validation/service check. No secrets printed.') from None
 except Exception as error:raise SystemExit('TRON deployment stopped: '+str(error)) from None
