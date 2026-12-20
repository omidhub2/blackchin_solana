#!/usr/bin/env python3
"""Activate the previously staged Polygon identity; never recreate custody keys."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.request
from polygon_activation_checks import bridge_probe_code, validate_cursor, readiness_status

NETWORK='polygon-mainnet'
DB='blackchin_evm_polygon_mainnet'
FOLDER=Path('/etc/blackchin-evm/polygon_mainnet')
BRIDGE=Path('/etc/blackchin-production/evm-bridge.json')
REVIEW=Path('/etc/blackchin-evm/review.json')
RPC='https://polygon.gateway.tenderly.co'
GENESIS='0xa9c28ce2141b56c474f1dc504bee9b01eb1bd7d1a507580d5519d4437a97de1b'
PRIVATE='blackchin-dashboard-authority-review.service'
UNITS=tuple('blackchin-evm-'+kind+'@polygon_mainnet.service' for kind in ('api','worker'))
DROP=Path('/etc/systemd/system')/(PRIVATE+'.d/zzzz-polygon-mainnet.conf')
FILES=('network-policy.mjs','usd-prices.mjs','domain.mjs','rpc.mjs','config.mjs')

def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)
def sql(query):return run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d',DB,input=query,text=True,capture_output=True).stdout.strip()
def cwd(unit):return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)
def public(path):
    if path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o022:raise RuntimeError('Unsafe service override.')
    return path.read_bytes(),path.stat()
def write_new(path,data,group='root',mode=0o640):
    path.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as stream:stream.write(data)
    os.chown(path,0,pwd.getpwnam(group).pw_gid)

def node(runtime,code,user='evm_polygon_mainnet_worker',config='worker.json',folder=FOLDER):
    output=run('runuser','-u',user,'--','env','EVM_CONFIG_FILE='+str(folder/config),
               'EVM_BRIDGE_CONFIG_FILE='+str(BRIDGE),'/usr/bin/node','--input-type=module','-e',code,
               capture_output=True,text=True,timeout=240)
    return json.loads(output.stdout)

def probe(runtime,audience=None,folder=FOLDER):
    if audience:
        code="import{readFileSync}from'node:fs';import{privateClient}from'"+str(runtime/'services/evm/transport.mjs')+"';const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE));const f=privateClient({networkId:c.networkId,key:readFileSync(c."+audience+"KeyFile,'utf8').trim(),audience:'"+audience+"',url:c."+audience+"Url});console.log(JSON.stringify(await f('/health')));"
    else:
        code=bridge_probe_code(cwd(CORE))
    user='evm_'+folder.name+'_worker' if audience else 'blackchin'
    return node(runtime,code,user=user,folder=folder)

KNOWN_PREVIOUS={'services/evm/network-policy.mjs': '4100103c98ce1e64be22e00fdf529683fc8c5cf3ad250c831de13ccbc6598c78', 'services/evm/usd-prices.mjs': '6d2c6ba8c9bcb664be604681110b2a7b2fc9346e8d7cdb3f745da10e54262982', 'services/evm/domain.mjs': 'a2ae390dc441fc1202fbee314cd616ad69a7a8b4a3a28bca0664c48e402e5432', 'services/evm/rpc.mjs': '2d9a604d282b7fb20540958ce21768f7986eae30698d59e0af5e0102a4acd3f0', 'services/evm/config.mjs': '7a7e1496359c85ab1ed515ec979263d7d8f8583fd55a3e60c35bbd5f525f3236', 'src/infrastructure/security/evm-bridge.js': '16e31d3c3e81d17d874dbe68b84e18ed8014a08c568a89474642afe75825664a', 'src/core/networks/catalog.js': '60f072d77a483f88f41fdb06f47a48d6b7fb34688c5e5c667611ba109bf9b158'}
CORE='blackchin-api.service'
CORE_FILES=('src/infrastructure/security/evm-bridge.js','src/core/networks/catalog.js')
CORE_DROP=Path('/etc/systemd/system/blackchin-api.service.d/zzzz-polygon-mainnet.conf')

def check_previous(previous,names):
    if previous.is_symlink() or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unsafe live source runtime.')
    for name in names:
        path=previous/name
        if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest()!=KNOWN_PREVIOUS[name]:raise RuntimeError('Unreviewed existing source change: '+name+'. Services preserved.')

def core_clone(previous,target,runtime):
    if previous.parent!=Path('/opt/blackchin-production/releases'):raise RuntimeError('Existing core release preserved.')
    if target.exists():
        if target.is_symlink() or target.stat().st_uid!=0 or target.stat().st_mode&0o022 or (target/'POLYGON_BASE').read_text().strip()!=str(previous) or any((target/name).read_bytes()!=(runtime/name).read_bytes() for name in CORE_FILES):raise RuntimeError('Unexpected prepared core runtime.')
        return
    check_previous(previous,CORE_FILES)
    with tempfile.TemporaryDirectory(prefix='.polygon-core-',dir=target.parent) as temp:
        stage=Path(temp)/'release';shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
        for name in CORE_FILES:
            path=stage/name;replacement=path.with_name(path.name+'.replace');shutil.copyfile(runtime/name,replacement);replacement.chmod(0o644);replacement.replace(path)
        (stage/'POLYGON_BASE').write_text(str(previous)+'\n');stage.chmod(0o755);stage.rename(target)

def wait_core():
    for attempt in range(60):
        try:
            with urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=10) as response:
                if response.status==200 and json.load(response).get('ready') is True:return
        except Exception:pass
        time.sleep(2)
    raise RuntimeError('Existing core readiness deadline exceeded.')

def probe_tron():
    runtime=cwd('blackchin-tron-worker.service')
    code="import{readFileSync}from'node:fs';import{privateClient}from'"+str(runtime/'services/tron/transport.mjs')+"';const c=JSON.parse(readFileSync('/etc/blackchin-tron/tron_mainnet/worker.json'));const call=privateClient({networkId:c.networkId,key:readFileSync(c.authorityKeyFile,'utf8').trim(),audience:'authority',url:c.authorityUrl});console.log(JSON.stringify(await call('/health')));"
    result=run('runuser','-u','tron_mainnet_worker','--','/usr/bin/node','--input-type=module','-e',code,capture_output=True,text=True,timeout=30)
    if json.loads(result.stdout).get('ready') is not True:raise RuntimeError('Existing TRON Authority readiness failed.')

def activate(args):
    if not args.activate:
        print('Plan: activate staged Polygon Mainnet API/worker, ERC20 catalog, automatic Tenant API wallet setup, USD network policy and shared dashboard. No wallet/payment or automatic unfreeze.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run --activate with sudo. Existing keys are reused; no Vault Root Token required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or any(not re.fullmatch('[a-f0-9]{64}',v) for v in (args.runtime_sha,args.ui_sha)):raise RuntimeError('Exact artifact identities required.')
    lock=os.open('/run/lock/blackchin-polygon-mainnet.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    scripts=Path(__file__).resolve().parent
    artifacts=[scripts.parent/'dist'/(prefix+args.commit+'.tar.gz') for prefix in ('blackchin-evm-','dashboard-ui-')]
    for path,expected in zip(artifacts,(args.runtime_sha,args.ui_sha)):
        with path.open('rb') as stream:
            if hashlib.file_digest(stream,'sha256').hexdigest()!=expected:raise RuntimeError('Artifact checksum mismatch.')
    helpers=runpy.run_path(str(scripts/'activate-bsc-mainnet-receive.py'))
    protected,replace=helpers['protected'],helpers['replace']
    saved={path:protected(path) for path in (BRIDGE,REVIEW,FOLDER/'api.json',FOLDER/'worker.json')}
    api,worker=[json.loads(saved[FOLDER/(kind+'.json')][0]) for kind in ('api','worker')]
    registries={path:json.loads(saved[path][0]) for path in (BRIDGE,REVIEW)}
    for value in registries.values():
        if not isinstance(value.get('networks'),list) or any(row['networkId']==NETWORK for row in value['networks']):raise RuntimeError('Existing Polygon registry entry preserved. This command is for first activation only.')
    for config,kind in ((api,'api'),(worker,'worker')):
        if config['networkId']!=NETWORK or config.get('withdrawalsEnabled') is not False or config['rpcUrl']!=RPC or config['genesisHash']!=GENESIS or config['database']!={'host':'/var/run/postgresql','database':DB,'user':'evm_polygon_mainnet_'+kind}:raise RuntimeError('Unexpected staged Polygon configuration.')
    if api['executionEnabled'] is not False:raise RuntimeError('Expected execution-disabled staged API.')
    tables=('evm_roots','evm_accounts','evm_operations','evm_withdrawals','evm_chain_events')
    if sql('SELECT '+'+'.join('(SELECT count(*) FROM '+table+')' for table in tables))!='0':raise RuntimeError('Initial activation requires empty Polygon wallet/evidence tables. Data preserved.')
    if sql("SELECT network_id||':'||chain_id||':'||genesis_hash FROM evm_instance;")!=NETWORK+':137:'+GENESIS:raise RuntimeError('Polygon database identity mismatch.')
    for unit in UNITS:
        state=subprocess.run(['systemctl','is-active',unit],cwd='/',capture_output=True,text=True).stdout.strip()
        if state not in ('inactive','failed','unknown'):raise RuntimeError('Existing Polygon service preserved.')
    for unit in (PRIVATE,'blackchin-api','blackchin-web','blackchin-evm-signer@polygon_mainnet','blackchin-evm-polygon-mainnet-vault-agent'):
        run('systemctl','is-active','--quiet',unit)
    drops=[Path('/etc/systemd/system')/(unit+'.d/10-pinned-runtime.conf') for unit in UNITS]
    if any(path.exists() or path.is_symlink() for path in (*drops,DROP)):raise RuntimeError('Existing Polygon override preserved.')
    runtime=Path('/opt/blackchin-evm/releases')/args.commit
    if runtime.exists():
        if runtime.is_symlink() or runtime.stat().st_uid!=0 or runtime.stat().st_mode&0o022 or (runtime/'DEPLOYED_COMMIT').read_text().strip()!=args.commit:raise RuntimeError('Unexpected existing runtime.')
    else:runtime=helpers['install'](artifacts[0],args.commit,args.runtime_sha)
    if sql('SELECT checksum FROM evm_schema_migrations WHERE version=1;')!=hashlib.sha256((runtime/'services/evm/sql/business.sql').read_bytes()).hexdigest():raise RuntimeError('Original schema history mismatch.')
    migration=(runtime/'services/evm/sql/002_network_usd_policy.sql').read_text()
    grants=(runtime/'services/evm/sql/002_network_usd_polygon_grants.sql').read_text()
    checksum=hashlib.sha256((migration+grants).encode()).hexdigest()
    installed=sql('SELECT checksum FROM evm_schema_migrations WHERE version=2;')
    if installed and installed!=checksum:raise RuntimeError('USD migration history drift.')
    if sql('SELECT count(*) FROM evm_schema_migrations WHERE version NOT IN(1,2);')!='0':raise RuntimeError('Unexpected migration history.')
    # Verify live chain, genesis, finality, fee RPC and all token contracts BEFORE activation.
    verification="import{readFileSync}from'node:fs';import{rpcFor}from'"+str(runtime/'services/evm/config.mjs')+"';import{verifyPolygonTokens}from'"+str(runtime/'services/evm/polygon-token-catalog.mjs')+"';const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE));const r=rpcFor(c);const tokens=await verifyPolygonTokens(r);const b=await r.call('eth_getBlockByNumber',['latest',false]);if(!b.baseFeePerGas)throw Error('EIP1559_REQUIRED');await r.call('eth_maxPriorityFeePerGas');console.log(JSON.stringify({height:(await r.finalizedHeight()).toString(),tokens}));"
    print('Verifying Polygon Mainnet contracts, metadata, finalized logs and gas RPC before activation.',flush=True)
    verified=node(runtime,verification)
    print('Polygon: 20 ERC20 contracts and canonical log support verified.',flush=True)
    cursor_text=sql('SELECT row_to_json(c)::text FROM (SELECT network_id,height::text AS height,block_hash,status FROM evm_scanner_cursor) c;')
    if cursor_text:
        prepared=json.loads(protected(FOLDER.parent/'polygon-mainnet-preparation.json')[0])
        if prepared.get('commit')!=args.commit or prepared.get('phase')!='signer':raise RuntimeError('Only the same stopped deployment can resume an existing scanner cursor.')
        cursor=json.loads(cursor_text)
        if cursor.get('network_id')!=NETWORK or not re.fullmatch('0|[1-9][0-9]*',str(cursor.get('height',''))):raise RuntimeError('Unexpected scanner identity; cursor preserved.')
        tag=hex(int(cursor['height']))
        anchor_code="import{readFileSync}from'node:fs';import{rpcFor}from'"+str(runtime/'services/evm/config.mjs')+"';const r=rpcFor(JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE)));await r.verifyNetworkIdentity();console.log(JSON.stringify(await r.call('eth_getBlockByNumber',["+json.dumps(tag)+",false])));"
        validate_cursor(cursor,node(runtime,anchor_code),verified['height'])
        print('Existing scanner cursor verified against finalized Polygon history. Resuming without resetting or skipping blocks.',flush=True)
    signer=probe(runtime,'signer')
    if signer.get('ready') is not True or signer.get('networkId')!=NETWORK:raise RuntimeError('Existing Polygon signer unavailable.')
    existing_ready=[]
    for row in registries[REVIEW]['networks']:
        if row['networkId'] in ('bsc-mainnet','ethereum-mainnet'):
            folder=FOLDER.parent/row['networkId'].replace('-','_')
            try:healthy=probe(runtime,'authority',folder).get('ready') is True
            except Exception:healthy=False
            if not healthy:raise RuntimeError('Existing EVM Authority must be healthy before Polygon activation.')
            existing_ready.append(folder)
    probe_tron()
    # Add only the two exact peer mappings; never give the reviewer signer DB access.
    mapping=runpy.run_path(str(scripts/'connect-evm-mainnet-review.py'))
    mapping['prepare'].__globals__.update(NETWORKS=('polygon_mainnet',),MAP='blackchin_polygon_mainnet_review',MARKER='# BLACKCHIN POLYGON MAINNET REVIEW',BACKUP_SUFFIX='.before-polygon-mainnet-review')
    hba,ident=[Path(mapping['sql']('SHOW '+kind)) for kind in ('hba_file','ident_file')]
    blocks=mapping['prepare'].__globals__['blocks']()
    if not any(mapping['prepare'].__globals__['MARKER'] in p.read_text() for p in (hba,ident)):mapping['prepare']()
    elif any(block not in path.read_text() for path,block in zip((hba,ident),blocks)):raise RuntimeError('Incomplete existing peer mappings.')
    for database,role in mapping['prepare'].__globals__['rows']():
        if run('runuser','-u','blackchin-authority-review','--','psql','-X','-w','-At','-U',role,'-d',database,'-c','SELECT current_user',capture_output=True,text=True).stdout.strip()!=role:raise RuntimeError('Private reviewer mapping failed.')
    denied=subprocess.run(['runuser','-u','blackchin-authority-review','--','psql','-X','-w','-U','evm_polygon_mainnet_signer','-d',DB+'_signer','-c','SELECT 1'],cwd='/',capture_output=True)
    if denied.returncode==0:raise RuntimeError('Unexpected reviewer signer database access.')
    previous_core=cwd(CORE);core_target=previous_core.parent/(args.commit+'-polygon-api')
    if CORE_DROP.exists() or CORE_DROP.is_symlink():raise RuntimeError('Existing Polygon API override preserved.')
    core_clone(previous_core,core_target,runtime)
    previous=cwd(PRIVATE);check_previous(previous,tuple('services/evm/'+name for name in FILES));target=Path('/opt/blackchin-production/releases')/(args.commit+'-polygon')
    if previous.parent!=target.parent or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected private identity runtime.')
    if (previous/'services/evm/package-lock.json').read_bytes()!=(runtime/'services/evm/package-lock.json').read_bytes():raise RuntimeError('Private dependency lock mismatch.')
    if target.exists():
        if target.is_symlink() or target.stat().st_uid!=0 or (target/'POLYGON_BASE').read_text().strip()!=str(previous) or any((target/'services/evm'/name).read_bytes()!=(runtime/'services/evm'/name).read_bytes() for name in FILES):raise RuntimeError('Unexpected existing private runtime.')
    else:
        with tempfile.TemporaryDirectory(prefix='.polygon-',dir=target.parent) as temp:
            stage=Path(temp)/'release';shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
            for name in FILES:
                path=stage/'services/evm'/name;temporary=path.with_name(name+'.replace');shutil.copyfile(runtime/'services/evm'/name,temporary);temporary.chmod(0o644);temporary.replace(path)
            (stage/'POLYGON_BASE').write_text(str(previous)+'\n');stage.chmod(0o755);stage.rename(target)
    proofs=(FOLDER/'api/setup-proof.key',FOLDER/'review/setup-proof.key')
    authorization=FOLDER/'review/authorization.key'
    key=protected(FOLDER/'worker/authorization.key')[0]
    if not re.fullmatch(rb'[a-f0-9]{64}\n?',key):raise RuntimeError('Invalid authorization transport key.')
    if any(path.is_symlink() for path in (*proofs,authorization)):raise RuntimeError('Unexpected key symlink.')
    if any(path.exists() for path in proofs):
        if not all(path.exists() for path in proofs) or protected(proofs[0])[0]!=protected(proofs[1])[0]:raise RuntimeError('Incomplete setup proof key pair.')
        if not re.fullmatch(rb'[a-f0-9]{64}\n?',protected(proofs[0])[0]):raise RuntimeError('Invalid setup proof key.')
    if authorization.exists() and protected(authorization)[0]!=key:raise RuntimeError('Authorization key mismatch.')
    backup=Path('/var/backups/blackchin')/('polygon-mainnet-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()));backup.mkdir(mode=0o700,parents=True)
    for index,(path,(data,_)) in enumerate(saved.items()):write_new(backup/(str(index)+'-'+path.name),data,mode=0o600)
    api.update(rpcMinIntervalMs=250,executionEnabled=True,withdrawalsEnabled=True,policyMode='network-usd',autoTenantSetup=True,setupProofKeyFile=str(proofs[0]))
    worker.update(rpcMinIntervalMs=250,withdrawalsEnabled=True,policyMode='network-usd',scannerStartHeight=verified['height'],scannerBatchSize=10)
    bridge_entry=json.loads(protected(FOLDER/'bridge-entry.json')[0]);review_entry=json.loads(protected(FOLDER/'review-entry.json')[0])
    if bridge_entry['networkId']!=NETWORK or bridge_entry['url']!='http://127.0.0.1:3240/' or review_entry['networkId']!=NETWORK or review_entry['port']!=3243 or review_entry['genesisHash']!=GENESIS or review_entry['rpcUrl']!=RPC or review_entry['businessDatabase']!={'host':'/var/run/postgresql','database':DB,'user':'evm_polygon_mainnet_reviewer'} or review_entry['database']!={'host':'/var/run/postgresql','database':DB+'_authority','user':'evm_polygon_mainnet_authority'}:raise RuntimeError('Staged registry identity mismatch.')
    review_entry.update(rpcMinIntervalMs=250,policyMode='network-usd',autoTenantSetup=True,authorizationKeyFile=str(authorization),setupProofKeyFile=str(proofs[1]))
    for path,row in ((BRIDGE,bridge_entry),(REVIEW,review_entry)):registries[path]['networks'].append(row)
    try:
        run('systemctl','stop',PRIVATE,CORE,timeout=90)
        if not installed:sql("BEGIN; SET LOCAL ROLE evm_polygon_mainnet_migrator; SELECT pg_advisory_xact_lock(hashtext('polygon-mainnet:usd-migration'));\n"+migration+'\n'+grants+"\nINSERT INTO evm_schema_migrations(version,checksum) VALUES(2,'"+checksum+"'); COMMIT;")
        if not authorization.exists():write_new(authorization,key,'blackchin-authority-review')
        if not proofs[0].exists():
            proof=(secrets.token_hex(32)+'\n').encode()
            for path,group in zip(proofs,('evm_polygon_mainnet_api','blackchin-authority-review')):write_new(path,proof,group)
        for path,row in ((FOLDER/'api.json',api),(FOLDER/'worker.json',worker),*registries.items()):replace(path,(json.dumps(row,indent=2)+'\n').encode(),saved[path][1])
        # Catalog writes use the restricted reviewer role, not the API or signer.
        catalog="import pg from'"+str(runtime/'services/evm/node_modules/pg/lib/index.js')+"';import{configurePolygonTokens}from'"+str(runtime/'services/evm/polygon-token-catalog.mjs')+"';const db=new pg.Pool({host:'/var/run/postgresql',database:'"+DB+"',user:'evm_polygon_mainnet_reviewer'});try{await configurePolygonTokens(db,"+json.dumps(verified['tokens'])+",'deployment:polygon-mainnet');console.log('{}');}finally{await db.end();}"
        node(runtime,catalog,user='blackchin-authority-review')
        for path in drops:write_new(path,('[Service]\nWorkingDirectory='+str(runtime)+'\n').encode(),mode=0o644)
        write_new(CORE_DROP,('[Service]\nWorkingDirectory='+str(core_target)+'\n').encode(),mode=0o644)
        write_new(DROP,('[Service]\nWorkingDirectory='+str(target)+'\n').encode(),mode=0o644)
        run('systemctl','daemon-reload');run('systemctl','start',CORE,PRIVATE,*UNITS,timeout=90);wait_core()
        for attempt in range(90):
            if attempt%5==0:print('Waiting for authenticated Polygon custody, scanner and execution readiness.',flush=True)
            try:
                health=probe(runtime)
                authority=None
                if health.get('ready') is True:
                    try:authority=probe(runtime,'authority')
                    except (subprocess.CalledProcessError,subprocess.TimeoutExpired):authority={}
                ready,diagnostic=readiness_status(health,authority)
                if ready:break
                if attempt%5==0:print(json.dumps(diagnostic),flush=True)
            except (subprocess.CalledProcessError,subprocess.TimeoutExpired):
                if attempt%5==0:print('Readiness subprocess failed; no private process output printed.',flush=True)
            time.sleep(2)
        else:raise RuntimeError('Polygon API/worker/Authority readiness failed.')
        for unit,expected in [*zip(UNITS,(runtime,runtime)),(PRIVATE,target),(CORE,core_target)]:
            if cwd(unit)!=expected:raise RuntimeError('Pinned runtime override not applied.')
        for folder in existing_ready:
            if probe(runtime,'authority',folder).get('ready') is not True:raise RuntimeError('Existing network Authority readiness regressed.')
        probe_tron()
        for url in ('http://127.0.0.1:3000/health/ready','https://91.239.211.189/login'):
            with urllib.request.urlopen(url,timeout=10) as response:
                if response.status!=200:raise RuntimeError('Existing core readiness failed.')
        run('systemctl','enable',*UNITS)
    except BaseException:
        subprocess.run(['systemctl','stop',*UNITS],cwd='/',timeout=60)
        subprocess.run(['systemctl','disable',*UNITS],cwd='/')
        for path,(data,stat) in saved.items():replace(path,data,stat)
        for path in (*drops,DROP,CORE_DROP):path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'],cwd='/');subprocess.run(['systemctl','restart',CORE,PRIVATE],cwd='/',timeout=60)
        print('Polygon activation stopped. Previous registries/configuration restored; Polygon API/worker stopped. Keys, migrations and audit evidence preserved. No other network configuration changed.')
        raise
    write_new(FOLDER/'activated.json',(json.dumps({'commit':args.commit,'networkId':NETWORK})+'\n').encode(),mode=0o600)
    run('python3',str(scripts/'deploy-dashboard-ui.py'),str(artifacts[1]),args.commit,args.ui_sha,'--activate')
    print('Polygon Mainnet active: POL, 20 verified ERC20 contracts, custom token import and one USD policy per tenant/network.')
    print('Configure/unfreeze the Polygon policy and approve destinations in Security using existing second-admin MFA. No policy auto-enabled, HD root or payment created. Native deposits cover direct transfers; internal contract transfers require a trace adapter.')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('commit');parser.add_argument('runtime_sha');parser.add_argument('ui_sha');parser.add_argument('--activate',action='store_true')
    try:activate(parser.parse_args())
    except subprocess.CalledProcessError:raise SystemExit('Polygon deployment stopped by a validation/service check. No secrets printed.') from None
    except Exception as error:raise SystemExit('Polygon deployment stopped: '+str(error)) from None
