#!/usr/bin/env python3
"""Update only TRON API/worker readiness and the pinned TRC20 catalog."""
import argparse
from datetime import datetime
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
import urllib.request

HERE=Path(__file__).resolve().parent
BASE=Path('/etc/blackchin-tron')
API='blackchin-tron-api.service'
WORKER='blackchin-tron-worker.service'
PRIVATE='blackchin-dashboard-authority-review.service'
UNITS=(API,WORKER)
OTHER_UNITS=('blackchin-api.service','blackchin-web.service','blackchin-dashboard-authority-review.service',
             'blackchin-tron-signer.service','blackchin-tron-mainnet-vault-agent.service',
             'blackchin-evm-api@bsc_mainnet.service','blackchin-evm-worker@bsc_mainnet.service',
             'blackchin-evm-api@ethereum_mainnet.service','blackchin-evm-worker@ethereum_mainnet.service')
NODE=r'''
import{readFileSync}from'node:fs';
const input=JSON.parse(readFileSync(0,'utf8')),base=input.runtime+'/services/tron/';
const {rpcFor,pool,assertDatabase}=await import(base+'config.mjs');
const {verifyTronTokens,configureTronTokens}=await import(base+'token-catalog.mjs');
const config={...JSON.parse(readFileSync('/etc/blackchin-tron/review.json','utf8')).networks.find(row=>row.networkId==='tron-mainnet'),chainId:'tron-mainnet'};
if(!config.businessDatabase||config.businessDatabase.database!=='blackchin_tron_mainnet'||config.businessDatabase.user!=='tron_mainnet_reviewer')throw Error('EXPECTED_TRON_REVIEWER');
const db=pool(config.businessDatabase,'tron_mainnet_reviewer'),rpc=rpcFor(config);
try{
 await assertDatabase(db,'business',config);
 if(input.mode==='restore'){
  await configureTronTokens(db,input.verified,'deployment:tron_catalog_rollback',{restore:input.snapshot});
  console.log(JSON.stringify({restored:true}));
 }else if(input.mode==='probe'){
  const verified=await verifyTronTokens(rpc,{onVerified:row=>console.error('Verified TRC20: '+row.symbol)});
  const rows=(await db.query("SELECT * FROM tron_assets WHERE network_id='tron-mainnet' AND kind='trc20'")).rows;
  for(const token of verified){const old=rows.find(row=>row.id===token.id);if(old&&(old.decimals!==token.decimals||old.code_hash!==token.codeHash||old.contract_address!==token.contract))throw Error('TOKEN_IDENTITY_CHANGED');}
  console.log(JSON.stringify({verified}));
 }else if(input.mode==='configure'){
  const snapshot=await configureTronTokens(db,input.verified,'deployment:tron_mainnet_catalog');
  console.log(JSON.stringify({snapshot}));
 }else{
  const assets=(await db.query("SELECT id,symbol,enabled FROM tron_assets WHERE network_id='tron-mainnet'")).rows;
  console.log(JSON.stringify({assets}));
 }
}catch(error){console.log(JSON.stringify({error:error.code??'TRON_CATALOG_CHECK_FAILED'}));process.exitCode=1;}
finally{await db.end();}
'''


def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)


def cwd(unit):return Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value',text=True,capture_output=True).stdout.strip()).resolve(strict=True)


def migration_metadata():
    # Migration history is intentionally not granted to the runtime reviewer.
    query='SELECT json_agg(migration) FROM (SELECT version,checksum FROM tron_schema_migrations ORDER BY version) migration'
    result=run('runuser','-u','postgres','--','psql','-X','-w','-At','-h','/var/run/postgresql','-v','ON_ERROR_STOP=1','-d','blackchin_tron_mainnet','-c',query,capture_output=True,text=True)
    return json.loads(result.stdout)


def node(runtime,mode,**extra):
    result=subprocess.run(['runuser','-u','blackchin-authority-review','--','/usr/bin/node','--input-type=module','-e',NODE],
                          input=json.dumps({'runtime':str(runtime),'mode':mode,**extra}),capture_output=True,text=True,cwd='/',timeout=300)
    # Only emit pinned token verification progress, never configuration or errors
    # from a child process that may have read protected credentials.
    for line in result.stderr.splitlines():
        if re.fullmatch(r'Verified TRC20: [A-Za-z0-9._-]{1,16}',line):print(line,flush=True)
    try:output=json.loads(result.stdout)
    except Exception:raise RuntimeError('TRON catalog check failed; protected configuration was not printed.') from None
    if result.returncode or output.get('error'):raise RuntimeError('TRON catalog check failed: '+str(output.get('error','TRON_CATALOG_CHECK_FAILED')))
    return output


def strip_health(text):
    text=text.replace("import {scannerReadiness} from './scanner-health.mjs';\n",'')
    start=text.index('    async health() {');end=text.index('    async assets()',start)
    return text[:start]+'HEALTH_REPLACEMENT\n'+text[end:]


def strip_token_verification(text):
    start=text.index(' async function verifyToken(');end=text.index(' async function getBalance(',start)
    return text[:start]+'TOKEN_VERIFICATION_REPLACEMENT\n'+text[end:]


def verify_runtime(old,new):
    for path in (old/'services/tron').glob('*.mjs'):
        current=new/'services/tron'/path.name
        if path.name=='engine.mjs':
            if strip_health(path.read_text())!=strip_health(current.read_text()):raise RuntimeError('Unexpected TRON transfer/approval logic change.')
        elif path.name=='execution-rpc.mjs':
            if strip_token_verification(path.read_text())!=strip_token_verification(current.read_text()):raise RuntimeError('Unexpected TRON fee, broadcast or transaction verification change.')
        elif path.name=='rpc.mjs':
            normalized=current.read_text().replace("'/wallet/getcontract','/wallet/getcontractinfo'","'/wallet/getcontract'")
            if normalized!=path.read_text():raise RuntimeError('Unexpected TRON RPC operation change.')
        elif path.read_bytes()!=current.read_bytes():raise RuntimeError('Unexpected TRON runtime change: '+path.name)
    for name in ('services/tron/package.json','services/tron/package-lock.json','src/core/networks/canonical.js',
                 'src/core/networks/amounts.js','src/infrastructure/security/hd-envelope.js'):
        if (old/name).read_bytes()!=(new/name).read_bytes():raise RuntimeError('TRON dependencies or shared custody source changed.')
    for path in (old/'services/tron/sql').glob('*.sql'):
        if path.read_bytes()!=(new/'services/tron/sql'/path.name).read_bytes():raise RuntimeError('Existing TRON migration changed.')


def private_runtime(old,runtime,commit,helpers):
    # Keep the existing Solana/EVM identity and review implementation byte for
    # byte; only the two TRON contract-read adapters gain factory support.
    if old.parent!=Path('/opt/blackchin-production/releases') or old.is_symlink() or old.stat().st_uid!=0 or old.stat().st_mode&0o022:raise RuntimeError('Unexpected private review runtime.')
    verify_runtime(old,runtime)
    target=old.parent/(commit+'-tron-catalog-private')
    if target.exists() or target.is_symlink():raise RuntimeError('Existing private catalog runtime preserved.')
    with tempfile.TemporaryDirectory(prefix='.tron-catalog-private-',dir=old.parent) as folder:
        stage=Path(folder)/'release';shutil.copytree(old,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
        for name in ('rpc.mjs','execution-rpc.mjs'):
            path=stage/'services/tron'/name
            data,metadata=helpers['public_file'](path)
            helpers['replace'](path,(runtime/'services/tron'/name).read_bytes(),metadata)
        stage.chmod(0o755);stage.rename(target)
    return target


def health(core):
    code="import{tronBridge}from'"+str(core/'src/infrastructure/security/tron-bridge.js')+"';console.log(JSON.stringify(await tronBridge('tron-mainnet',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{})));"
    result=run('runuser','-u','blackchin','--','env','TRON_BRIDGE_CONFIG_FILE='+str(BASE/'bridge.json'),'/usr/bin/node','--input-type=module','-e',code,text=True,capture_output=True,timeout=40)
    return json.loads(result.stdout)


def main(args):
    if not args.activate:
        print('Plan: validate 20 pinned TRC20 contracts; update only TRON API/worker readiness and catalog. No key, schema, policy or payment changes.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run --activate with sudo. No Vault token is required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):raise RuntimeError('Exact TRON artifact identity required.')
    lock=os.open('/run/lock/blackchin-tron-deploy.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe TRON deployment lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    for unit in (*UNITS,*OTHER_UNITS):run('systemctl','is-active','--quiet',unit)
    previous={unit:cwd(unit) for unit in UNITS};others={unit:cwd(unit) for unit in OTHER_UNITS}
    if any(path.parent!=Path('/opt/blackchin-tron/releases') or path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode&0o022 for path in previous.values()):raise RuntimeError('Unexpected active TRON runtime.')
    artifact=HERE.parent/'dist'/('blackchin-tron-'+args.commit+'.tar.gz')
    with artifact.open('rb') as stream:
        if hashlib.file_digest(stream,'sha256').hexdigest()!=args.sha256:raise RuntimeError('TRON artifact checksum mismatch.')
    helpers=runpy.run_path(str(HERE/'deploy-tron-mainnet.py'))
    runtime=helpers['install'](artifact,args.commit,args.sha256)
    for old in set(previous.values()):verify_runtime(old,runtime)
    drops={unit:Path('/etc/systemd/system')/(unit+'.d/zz-tron-catalog.conf') for unit in (*UNITS,PRIVATE)}
    if any(path.exists() or path.is_symlink() for path in drops.values()):raise RuntimeError('Existing TRON catalog override preserved; inspect before upgrading.')
    print('Verifying 20 TRC20 contracts against TRON Mainnet before any service or catalog change.',flush=True)
    checked=node(runtime,'probe');schema=migration_metadata()
    private=private_runtime(others[PRIVATE],runtime,args.commit,helpers)
    backup_root=Path('/var/backups/blackchin');backup_root.mkdir(mode=0o700,parents=True,exist_ok=True)
    if backup_root.is_symlink() or backup_root.stat().st_uid!=0:raise RuntimeError('Unsafe backup root.')
    backup=Path(tempfile.mkdtemp(prefix='tron-catalog-',dir=backup_root));backup.chmod(0o700)
    snapshot=None
    try:
        run('systemctl','stop',WORKER,timeout=60)
        configured=node(runtime,'configure',verified=checked['verified']);snapshot=configured['snapshot']
        helpers['save'](backup/'catalog-snapshot.json',json.dumps({'verified':checked['verified'],'snapshot':snapshot})+'\n',mode=0o600)
        for unit,path in drops.items():helpers['save'](path,'[Service]\nWorkingDirectory='+str(private if unit==PRIVATE else runtime)+'\n',mode=0o644)
        restart_at=time.time()-1
        run('systemctl','daemon-reload');run('systemctl','restart',*UNITS,PRIVATE,timeout=60)
        if any(cwd(unit)!=runtime for unit in UNITS):raise RuntimeError('TRON runtime overrides did not apply.')
        deadline=time.monotonic()+600
        while time.monotonic()<deadline:
            try:
                result=health(others['blackchin-api.service'])
                if result.get('executionReady') is True and result.get('scannerStatus') in ('caught_up','caught_up_verified') and all(row['status']=='ok' and datetime.fromisoformat(row['last_success'].replace('Z','+00:00')).timestamp()>=restart_at for row in result['workers']):break
                print('Waiting for TRON readiness: '+str(result.get('scannerStatus'))+', lag='+str(result.get('scannerLagBlocks')),flush=True)
            except Exception:print('Waiting for authenticated TRON readiness.',flush=True)
            time.sleep(3)
        else:raise RuntimeError('TRON readiness deadline exceeded.')
        actual=node(runtime,'state')
        if migration_metadata()!=schema or any(not any(asset['id']==token['id'] for asset in actual['assets']) for token in checked['verified']):raise RuntimeError('TRON catalog or migration verification failed.')
        if cwd(PRIVATE)!=private or any(cwd(unit)!=old for unit,old in others.items() if unit!=PRIVATE):raise RuntimeError('An unrelated runtime changed during TRON update.')
        helpers['wait_http_ready']('http://127.0.0.1:3000/health/ready',require_ready=True)
        helpers['wait_http_ready']('https://91.239.211.189/login')
    except BaseException:
        subprocess.run(['systemctl','stop',WORKER],cwd='/',timeout=60)
        if snapshot is not None:
            try:node(runtime,'restore',verified=checked['verified'],snapshot=snapshot)
            except Exception:print('Catalog restoration requires inspection of the private snapshot: '+str(backup),flush=True)
        for path in drops.values():path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'],cwd='/');subprocess.run(['systemctl','restart',*UNITS,PRIVATE],cwd='/',timeout=60)
        print('Previous TRON runtime restored. Keys, policies and transaction evidence preserved. Snapshot: '+str(backup),flush=True)
        raise
    helpers['save'](BASE/'catalog-deployment.json',json.dumps({'commit':args.commit,'runtime':str(runtime),'privateRuntime':str(private),'snapshot':str(backup),'tokens':20})+'\n',mode=0o600)
    print('TRON verified: 20 TRC20 contracts plus native TRX are registered. Existing operator disable decisions were preserved.')
    print('Canonical scanner readiness verified; cached head disagreement requires a matching fresh solidity anchor. No cursor reset or history skipped.')
    print('Refresh TRON > Network. Other networks, custody keys, withdrawal policies and migration history were preserved. No payment submitted.')


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('commit');parser.add_argument('sha256');parser.add_argument('--activate',action='store_true')
    try:main(parser.parse_args())
    except subprocess.TimeoutExpired:raise SystemExit('TRON verification timed out; no credentials printed. Inspect service state before retrying.') from None
    except subprocess.CalledProcessError:raise SystemExit('TRON catalog update stopped by a service/validation check; no secrets printed.') from None
    except Exception as error:raise SystemExit('TRON catalog update stopped: '+str(error)) from None
