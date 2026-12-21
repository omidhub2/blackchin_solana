#!/usr/bin/env python3
"""Connect existing BSC/Polygon services to verified protected PublicNode URLs."""
import argparse
import copy
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import time

BASE=Path('/etc/blackchin-evm')
REVIEW=BASE/'review.json'
PRIVATE='blackchin-dashboard-authority-review'
NETWORKS=('bsc-mainnet','polygon-mainnet')


def run(*args,**kwargs):return subprocess.run(args,cwd='/',check=True,**kwargs)


def protected(path):
    info=path.lstat()
    if path.is_symlink() or info.st_uid!=0 or info.st_mode&0o027 or not path.is_file() or info.st_size>131072:raise RuntimeError('UNSAFE_PROTECTED_CONFIGURATION')
    return path.read_bytes(),info


def write(path,data,mode,gid):
    temporary=path.with_name(path.name+'.publicnode-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,0,gid);temporary.replace(path)


def connected_config(config,network,url,scanner_batch_size=None):
    if network not in NETWORKS or config.get('networkId')!=network:raise RuntimeError('NETWORK_CONFIGURATION_MISMATCH')
    result=copy.deepcopy(config)
    result['rpcUrl']=url
    # Retain the existing exact-block log verification and five-contract chunks.
    result['tokenLogsUrl']=url
    if scanner_batch_size is not None:
        if type(scanner_batch_size) is not int or not 1<=scanner_batch_size<=500:raise RuntimeError('INVALID_SCANNER_BATCH_SIZE')
        existing=config.get('scannerBatchSize',10)
        if type(existing) is not int or not 1<=existing<=500:raise RuntimeError('INVALID_EXISTING_SCANNER_BATCH_SIZE')
        result['scannerBatchSize']=min(existing,scanner_batch_size)
    return result


def worker_status(network):
    query="SELECT json_build_object('workers',(SELECT json_agg(json_build_object('name',name,'status',status,'ageSeconds',EXTRACT(EPOCH FROM now()-last_success),'error',CASE WHEN last_error ~ '^[A-Z_]{1,80}$' THEN last_error ELSE NULL END)) FROM evm_worker_health),'cursor',(SELECT json_build_object('height',height,'status',status) FROM evm_scanner_cursor));"
    result=run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_'+network.replace('-','_'),input=query,capture_output=True,text=True)
    return json.loads(result.stdout.strip())


def resumed(status,before):
    cursor=status.get('cursor') or {}
    if cursor.get('status')!='running' or int(cursor.get('height',-1))<=before:return False
    return any(row['name']=='scanner' and row['status']=='ok' and row['ageSeconds'] is not None and row['ageSeconds']<60 for row in status.get('workers') or [])


def bridge_health(core,network):
    module=(core/'src/infrastructure/security/evm-bridge.js').as_uri()
    code="try{const{evmBridge}=await import("+json.dumps(module)+");const r=await evmBridge("+json.dumps(network)+",{kind:'dashboard',role:'admin',userId:'rpc-readiness-probe'},'health');console.log(JSON.stringify({ready:r.ready===true,executionReady:r.executionReady===true,networkValid:r.networkId==="+json.dumps(network)+"}));}catch{console.log(JSON.stringify({ready:false,executionReady:false,networkValid:false}));}"
    result=run('/usr/sbin/runuser','-u','blackchin','--','/usr/bin/node','--input-type=module','-e',code,env={'PATH':'/usr/bin:/bin','EVM_BRIDGE_CONFIG_FILE':'/etc/blackchin-production/evm-bridge.json'},capture_output=True,text=True,timeout=30)
    return json.loads(result.stdout.strip())


def main(activate=False,status_only=False,selected_network=None,scanner_batch_size=None):
    if os.geteuid()!=0:raise RuntimeError('SUDO_REQUIRED_FOR_PROTECTED_RPC_CONFIGURATION')
    os.environ['PATH']='/usr/sbin:/usr/bin:/sbin:/bin'
    lock=os.open('/run/lock/blackchin-publicnode.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('UNSAFE_DEPLOYMENT_LOCK')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    helper=runpy.run_path(str(Path(__file__).with_name('stage-publicnode-access.py')))
    if not helper['ENV'].is_file():raise RuntimeError('PROTECTED_PUBLICNODE_TOKEN_REQUIRED')
    profile=json.loads(protected(helper['PROFILE'])[0])
    if profile.get('version')!=1 or profile.get('authenticationMode')!='endpoint-path' or set(profile.get('networks',{}))!=set(NETWORKS):raise RuntimeError('VERIFIED_PUBLICNODE_PROFILE_REQUIRED')
    if not status_only and not -60<=time.time()-profile['verifiedAt']<=86400:raise RuntimeError('PUBLICNODE_PROFILE_EXPIRED_RERUN_STAGING')
    token=helper['token_value']();rpc=helper['rpc'];mode='endpoint-path'
    selected=(selected_network,) if selected_network else NETWORKS
    if any(network not in NETWORKS for network in selected):raise RuntimeError('UNKNOWN_NETWORK')
    states={network:helper['database_state'](network) for network in selected}
    if status_only:
        for network in selected:report(network,states[network],rpc,token)
        return
    originals={};changes={};units=[PRIVATE]
    review_data,review_info=protected(REVIEW);review=json.loads(review_data)
    entries=review.get('networks',[])
    if any(sum(row.get('networkId')==network for row in entries)!=1 for network in selected):raise RuntimeError('PRIVATE_REVIEW_REGISTRY_MISMATCH')
    core=Path(run('systemctl','show','blackchin-api','-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()).resolve(strict=True)
    if core.parent!=Path('/opt/blackchin-production/releases') or core.stat().st_uid!=0 or core.stat().st_mode&0o022:raise RuntimeError('UNEXPECTED_CORE_RUNTIME')
    private_env=dict(value.split('=',1) for value in shlex.split(run('systemctl','show',PRIVATE,'-p','Environment','--value',capture_output=True,text=True).stdout) if '=' in value)
    if private_env.get('EVM_REVIEW_CONFIG_FILE')!=str(REVIEW):raise RuntimeError('UNEXPECTED_ACTIVE_REVIEW_CONFIGURATION')
    for network in selected:
        state=states[network];chain,_,genesis=helper['NETWORKS'][network]
        if int(rpc(network,token,mode,'eth_chainId',[]),16)!=int(chain):raise RuntimeError('RPC_CHAIN_ID_MISMATCH')
        if rpc(network,token,mode,'eth_getBlockByNumber',['0x0',False])['hash'].lower()!=genesis:raise RuntimeError('RPC_GENESIS_MISMATCH')
        block=rpc(network,token,mode,'eth_getBlockByNumber',[hex(state['height']),False])
        if not block or block['hash'].lower()!=state['hash']:raise RuntimeError('CANONICAL_CURSOR_MISMATCH')
        for offset in range(0,len(state['tokens']),5):helper['logs'](network,token,mode,state,state['tokens'][offset:offset+5])
        url,_=helper['request_auth'](network,token,mode)
        folder=BASE/network.replace('-','_')
        for kind in ('api','worker'):
            path=folder/(kind+'.json');data,info=protected(path);config=json.loads(data)
            if config.get('genesisHash')!=genesis:raise RuntimeError('CONFIGURATION_GENESIS_MISMATCH')
            unit='blackchin-evm-'+kind+'@'+network.replace('-','_');units.append(unit)
            effective=dict(value.split('=',1) for value in shlex.split(run('systemctl','show',unit,'-p','Environment','--value',capture_output=True,text=True).stdout) if '=' in value)
            if effective.get('EVM_CONFIG_FILE')!=str(path):raise RuntimeError('UNEXPECTED_ACTIVE_NETWORK_CONFIGURATION')
            batch=scanner_batch_size if kind=='worker' else None
            next_config=connected_config(config,network,url,batch)
            originals[path]=(data,info);changes[path]=(json.dumps(next_config,indent=2)+'\n').encode()
            if batch is not None:print(network+': scanner batch '+str(config.get('scannerBatchSize',10))+' -> '+str(next_config['scannerBatchSize'])+'. Cursor unchanged.',flush=True)
        entry=folder/'review-entry.json'
        if entry.exists():
            data,info=protected(entry);originals[entry]=(data,info)
            changes[entry]=(json.dumps(connected_config(json.loads(data),network,url),indent=2)+'\n').encode()
        for index,row in enumerate(entries):
            if row.get('networkId')==network:entries[index]=connected_config(row,network,url)
        print(network+': existing configuration, canonical cursor and authenticated historical token logs verified.',flush=True)
    originals[REVIEW]=(review_data,review_info);changes[REVIEW]=(json.dumps(review,indent=2)+'\n').encode()
    for unit in units:
        loaded=run('systemctl','show',unit,'-p','LoadState','--value',capture_output=True,text=True).stdout.strip()
        if loaded!='loaded':raise RuntimeError('EXPECTED_INSTALLED_NETWORK_SERVICE')
    if not activate:
        print('Check complete. Use --activate to connect existing services. No service/configuration/cursor changed.')
        return
    if all(changes[path]==data for path,(data,_) in originals.items()):
        for network in selected:report(network,states[network],rpc,token)
        print('Verified PublicNode configuration already installed. No service restarted.')
        return
    backup=Path('/var/backups/blackchin-evm')/('publicnode-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()))
    backup.mkdir(parents=True,mode=0o700)
    manifest=[]
    for index,(path,(data,info)) in enumerate(originals.items()):
        name=str(index)+'.json';write(backup/name,data,0o600,0);manifest.append({'path':str(path),'backup':name,'mode':info.st_mode&0o777,'gid':info.st_gid})
    write(backup/'manifest.json',(json.dumps(manifest,indent=2)+'\n').encode(),0o600,0)
    try:
        run('systemctl','stop',*units,timeout=90)
        for path,data in changes.items():
            info=originals[path][1];write(path,data,info.st_mode&0o777,info.st_gid)
        run('systemctl','start',PRIVATE,*[u for u in units if u!=PRIVATE],timeout=90)
        deadline=time.monotonic()+180;pending=set(selected);seen={}
        while pending and time.monotonic()<deadline:
            for network in list(pending):
                state=worker_status(network)
                signature=json.dumps({'cursor':state.get('cursor'),'workers':[(row['name'],row['status'],row['error']) for row in state.get('workers') or []]},sort_keys=True)
                if seen.get(network)!=signature:
                    print(json.dumps({'networkId':network,'cursor':state.get('cursor'),'workers':state.get('workers')}),flush=True);seen[network]=signature
                if resumed(state,states[network]['height']):
                    health=bridge_health(core,network)
                    if all(health.values()):pending.remove(network);print(network+': scanner resumed and authenticated execution health verified.',flush=True)
            if pending:print('Waiting for scanner progress: '+', '.join(sorted(pending)),flush=True);time.sleep(5)
        if pending:raise RuntimeError('AUTHENTICATED_SCANNER_RESUME_NOT_VERIFIED')
    except BaseException:
        run('systemctl','stop',*units,timeout=90)
        for path,(data,info) in originals.items():write(path,data,info.st_mode&0o777,info.st_gid)
        run('systemctl','start',*units,timeout=90)
        print('RPC activation stopped; previous protected configurations restored. Scanner progress/audit evidence preserved.',flush=True)
        raise
    for network in selected:report(network,helper['database_state'](network),rpc,token)
    print('Protected PublicNode RPC connections active. No cursor reset, key/policy change or payment submitted. Existing backlog still requires scanning.')


def report(network,state,rpc,token):
    status=worker_status(network)
    head=int(rpc(network,token,'endpoint-path','eth_blockNumber',[]),16)
    height=int((status.get('cursor') or {}).get('height',state['height']))
    print(json.dumps({'networkId':network,'cursorHeight':height,'headHeight':head,'blocksBehindHead':max(0,head-height),'workers':status['workers']}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--activate',action='store_true');parser.add_argument('--status',action='store_true');parser.add_argument('--network',choices=NETWORKS);parser.add_argument('--scanner-batch-size',type=int,choices=range(1,501),metavar='1..500')
    try:
        args=parser.parse_args();main(args.activate,args.status,args.network,args.scanner_batch_size)
    except Exception as error:
        code=str(error) if re.fullmatch(r'[A-Z][A-Z0-9_]{0,100}',str(error)) else 'LOCAL_VALIDATION_OR_SERVICE_CHECK_FAILED'
        raise SystemExit('PublicNode connection stopped: '+code+'. No credentials printed. Protected backups are retained when created.') from None
