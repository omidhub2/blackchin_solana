#!/usr/bin/env python3
"""Opt-in POLYGON range scanning. Preserve custody, policies and every cursor."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import time

FILES=('rpc.mjs','config.mjs','scanner.mjs','scanner-range.mjs','rpc-read-policy.mjs')
UNITS=('blackchin-evm-worker@polygon_mainnet',)
FOLDER=Path('/etc/blackchin-evm/polygon_mainnet')
DROP_NAME='zzzzzzzzzzzzzzzzzzzzzzzz-polygon-range-scanner.conf'
LEGACY_DROP='zzzzzz-polygon-range-scanner.conf'

def require_runtime(run,target):
    actual=run('systemctl','show',UNITS[0],'-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()
    if actual!=str(target):raise RuntimeError('POLYGON_RUNTIME_OVERRIDE_SHADOWED')

def scanner_config(config,kind):
    result=dict(config)
    if result.get('networkId')!='polygon-mainnet':raise RuntimeError('POLYGON_CONFIGURATION_REQUIRED')
    result.update(rpcMinIntervalMs=100,rpcReadRetryLimit=2)
    if kind=='worker':
        if result.get('nativeTraceMode')!='direct-only':raise RuntimeError('EXISTING_DIRECT_TRANSFER_MODE_REQUIRED')
        result.update(scannerLogRangeEnabled=True,scannerBatchSize=100)
    elif kind!='api':raise RuntimeError('UNSUPPORTED_SERVICE_KIND')
    return result

def batch_config(config,batch):
    if type(batch) is not int or not 1<=batch<=100:raise RuntimeError('INVALID_CATCHUP_BATCH')
    if config.get('networkId')!='polygon-mainnet' or config.get('nativeTraceMode')!='direct-only' or config.get('scannerLogRangeEnabled') is not True or config.get('rpcMinIntervalMs')!=100 or type(config.get('rpcReadRetryLimit')) is not int or not 0<=config['rpcReadRetryLimit']<=2:raise RuntimeError('VERIFIED_RANGE_SCANNER_CONFIGURATION_REQUIRED')
    result=dict(config);result['scannerBatchSize']=batch;return result

def tune_batch(tool,helper,batch,activate):
    run=tool['run'];write=tool['write'];path=FOLDER/'worker.json';data,info=tool['protected'](path)
    original=json.loads(data);updated=batch_config(original,batch)
    if updated==original:print('Requested POLYGON batch is already configured. No service restarted.');return
    print('POLYGON catch-up batch '+str(original.get('scannerBatchSize',10))+' -> '+str(batch)+'. RPC pace, 25-block verification windows, cursor and financial policies preserved.',flush=True)
    if not activate:print('Use --activate to apply this worker-only configuration change.');return
    backup=Path('/var/backups/blackchin-evm')/('polygon-batch-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()));backup.mkdir(mode=0o700,parents=True);write(backup/'worker.json',data,0o600,0)
    def generation():
        return run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_polygon_mainnet',input="SELECT last_success::text FROM evm_worker_health WHERE name='scanner';",capture_output=True,text=True).stdout.strip()
    try:
        run('systemctl','stop',UNITS[0],timeout=90)
        before=helper['database_state']('polygon-mainnet')['height'];previous_success=generation()
        write(path,(json.dumps(updated,indent=2)+'\n').encode(),info.st_mode&0o777,info.st_gid)
        run('systemctl','start',UNITS[0],timeout=90)
        deadline=time.monotonic()+180;verified=False
        while time.monotonic()<deadline:
            state=tool['worker_status']('polygon-mainnet');print(json.dumps({'networkId':'polygon-mainnet','cursor':state['cursor'],'workers':state['workers']}),flush=True)
            if tool['resumed'](state,before) and generation()!=previous_success:verified=True;break
            time.sleep(5)
        if not verified:raise RuntimeError('NEW_CATCHUP_BATCH_SUCCESS_NOT_VERIFIED')
    except BaseException:
        run('systemctl','stop',UNITS[0],timeout=90);write(path,data,info.st_mode&0o777,info.st_gid);run('systemctl','start',UNITS[0],timeout=90)
        print('Previous POLYGON worker configuration restored. Cursor progress retained.',flush=True);raise
    print('A complete new POLYGON catch-up batch succeeded. RPC spacing/retry caps unchanged; no cursor reset, financial policy or key change. Other services were not restarted.')

def main(activate,batch=None):
    if os.geteuid()!=0:raise RuntimeError('SUDO_REQUIRED')
    os.environ['PATH']='/usr/sbin:/usr/bin:/sbin:/bin';repo=Path(__file__).resolve().parents[1]
    tool=runpy.run_path(str(repo/'scripts/activate-publicnode-access.py'))
    helper=runpy.run_path(str(repo/'scripts/stage-publicnode-access.py'))
    run=tool['run'];write=tool['write'];protected=tool['protected']
    lock=os.open('/run/lock/blackchin-publicnode.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('UNSAFE_LOCK')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    state=helper['database_state']('polygon-mainnet')
    previous=Path(run('systemctl','show',UNITS[0],'-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()).resolve(strict=True)
    peer=str(previous)
    if previous.parent!=Path('/opt/blackchin-evm/releases') or str(previous)!=peer or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('UNEXPECTED_POLYGON_SERVICE_RUNTIME')
    content={name:(repo/'infra/evm/polygon-range'/name).read_bytes() for name in FILES}
    revision=hashlib.sha256(b''.join(content.values())).hexdigest()[:16]
    target=previous.parent/('polygon-ranges-'+revision)
    if previous==target:
        if any((target/'services/evm'/name).read_bytes()!=data for name,data in content.items()):raise RuntimeError('ACTIVE_RANGE_SOURCE_MISMATCH')
        require_runtime(run,target)
        if batch is not None:tune_batch(tool,helper,batch,activate);return
        print(json.dumps({'alreadyInstalled':True,'status':tool['worker_status']('polygon-mainnet')}));return
    if batch is not None:raise RuntimeError('INSTALL_VERIFIED_RANGE_SCANNER_BEFORE_BATCH_TUNING')
    baseline=json.loads((repo/'infra/evm/polygon-range-scanner-baseline.json').read_text())
    for name,expected in baseline.items():
        if hashlib.sha256((previous/name).read_bytes()).hexdigest()!=expected:raise RuntimeError('RUNNING_POLYGON_SOURCE_CHANGED')
    if target.exists():
        if target.is_symlink() or target.stat().st_uid!=0 or target.stat().st_mode&0o022 or (target/'POLYGON_RANGE_BASE').read_text().strip()!=str(previous) or any((target/'services/evm'/name).read_bytes()!=data for name,data in content.items()):raise RuntimeError('PREPARED_RANGE_RUNTIME_MISMATCH')
    else:
        with tempfile.TemporaryDirectory(prefix='.polygon-ranges-',dir=previous.parent) as name:
            stage=Path(name)/'release';shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
            for name,data in content.items():write(stage/'services/evm'/name,data,0o644,0)
            write(stage/'POLYGON_RANGE_BASE',(str(previous)+'\n').encode(),0o644,0);stage.chmod(0o755);stage.rename(target)
    if not helper['ENV'].is_file():raise RuntimeError('PROTECTED_PUBLICNODE_TOKEN_REQUIRED')
    token=helper['token_value']();url,_=helper['request_auth']('polygon-mainnet',token,'endpoint-path')
    originals={};changes={};configs={};drops={};legacy=None
    for kind,unit in zip(('worker',),UNITS):
        path=FOLDER/(kind+'.json');data,info=protected(path);config=json.loads(data)
        if config.get('rpcUrl')!=url or config.get('tokenLogsUrl')!=url:raise RuntimeError('VERIFIED_PUBLICNODE_CONNECTION_REQUIRED')
        configs[kind]=scanner_config(config,kind);originals[path]=(data,info);changes[path]=(json.dumps(configs[kind],indent=2)+'\n').encode()
        drop=Path('/etc/systemd/system')/(unit+'.service.d/'+DROP_NAME)
        if drop.exists() or drop.is_symlink():raise RuntimeError('EXISTING_RANGE_OVERRIDE_PRESERVED')
        old=drop.with_name(LEGACY_DROP)
        if old.exists() or old.is_symlink():
            info=old.lstat()
            expected='[Service]\nWorkingDirectory='+str(target)+'\n'
            if old.is_symlink() or info.st_uid!=0 or info.st_mode&0o022 or old.read_text()!=expected:raise RuntimeError('LEGACY_OVERRIDE_CHANGED')
            legacy=(old,old.read_bytes())
        drops[unit]=drop
    if not activate:print('Prepared guarded POLYGON runtime. Use --activate for a read-only provider preflight and controlled Polygon worker restart. No cursor/policy/key changed.');return
    backup=Path('/var/backups/blackchin-evm')/('range-scanner-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()));backup.mkdir(mode=0o700,parents=True)
    for path,(data,_) in originals.items():write(backup/path.name,data,0o600,0)
    try:
        run('systemctl','stop',*UNITS,timeout=90)
        # Preflight the bounded range against the provider using the actual saved
        # cursor. The token is supplied on stdin, never in command arguments.
        payload={'config':configs['worker'],'state':helper['database_state']('polygon-mainnet')}
        state=payload['state']
        code="const{readFileSync}=await import('node:fs');const input=JSON.parse(readFileSync(0,'utf8'));const{rpcFor}=await import("+json.dumps((target/'services/evm/config.mjs').as_uri())+");const rpc=rpcFor(input.config);await rpc.verifyNetworkIdentity();const first=await rpc.call('eth_getBlockByNumber',['0x'+(BigInt(input.state.height)+1n).toString(16),false]);const last=await rpc.call('eth_getBlockByNumber',['0x'+(BigInt(input.state.height)+25n).toString(16),false]);if(first.parentHash.toLowerCase()!==input.state.hash)throw Error('Canonical cursor mismatch');await rpc.scanTransferLogsRange({first,last,contracts:input.state.tokens,toTopics:['0x'+'0'.repeat(63)+'1']});console.log('Authenticated range provider and saved canonical cursor verified. No database writes.');"
        code="try{"+code+"}catch(error){console.log(JSON.stringify({check:'range_provider_preflight',ok:false,error:typeof error.code==='string'&&/^[A-Z_]{1,80}$/.test(error.code)?error.code:'PREFLIGHT_FAILED'}));process.exitCode=1;}"
        try:result=run('/usr/sbin/runuser','-u','evm_polygon_mainnet_worker','--','/usr/bin/node','--input-type=module','-e',code,input=json.dumps(payload),capture_output=True,text=True,timeout=90)
        except subprocess.CalledProcessError as error:
            for line in (error.stdout or '').splitlines():
                try:report=json.loads(line)
                except ValueError:continue
                if isinstance(report,dict) and set(report)=={'check','ok','error'} and report['check']=='range_provider_preflight' and report['ok'] is False and isinstance(report['error'],str) and report['error'].isupper() and all(c.isalpha() or c=='_' for c in report['error']):print(json.dumps(report),flush=True)
            raise RuntimeError('RANGE_PROVIDER_PREFLIGHT_FAILED') from None
        print(result.stdout.strip(),flush=True)
        for path,data in changes.items():info=originals[path][1];write(path,data,info.st_mode&0o777,info.st_gid)
        for unit,path in drops.items():path.parent.mkdir(parents=True,exist_ok=True);write(path,('[Service]\nWorkingDirectory='+str(target)+'\n').encode(),0o644,0)
        if legacy:legacy[0].unlink()
        run('systemctl','daemon-reload');run('systemctl','start',*UNITS,timeout=90)
        require_runtime(run,target)
        deadline=time.monotonic()+180;verified=False
        while time.monotonic()<deadline:
            status=tool['worker_status']('polygon-mainnet')
            print(json.dumps({'networkId':'polygon-mainnet','cursor':status['cursor'],'workers':status['workers']}),flush=True)
            if tool['resumed'](status,state['height']):verified=True;break
            time.sleep(5)
        if not verified:raise RuntimeError('RANGE_SCANNER_PROGRESS_NOT_VERIFIED')
    except BaseException:
        run('systemctl','stop',*UNITS,timeout=90)
        for path,(data,info) in originals.items():write(path,data,info.st_mode&0o777,info.st_gid)
        for path in drops.values():path.unlink(missing_ok=True)
        if legacy:write(legacy[0],legacy[1],0o644,0)
        run('systemctl','daemon-reload');run('systemctl','start',*UNITS,timeout=90)
        print('Previous POLYGON runtime/settings restored. Cursor/audit progress retained; no key or policy changed.',flush=True);raise
    print('POLYGON bounded range scanner active; readonly HTTP 429 retries and request pacing enabled. No block skipped, cursor reset, policy/key change or new transfer request created.')
    print('Measure backlog reduction before declaring Polygon deposits current. Other network services were not changed.')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--activate',action='store_true');parser.add_argument('--batch-size',type=int,choices=range(1,101),metavar='1..100')
    try:
        args=parser.parse_args();main(args.activate,args.batch_size)
    except Exception as error:
        code=str(error) if str(error).isupper() and all(c.isalpha() or c=='_' for c in str(error)) else 'VALIDATION_OR_SERVICE_CHECK_FAILED'
        raise SystemExit('POLYGON range upgrade stopped: '+code+'. No private process output or credentials printed.') from None
