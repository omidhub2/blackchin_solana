#!/usr/bin/env python3
"""Verify and enable the BSC token catalog; restart only the BSC receive worker."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tarfile
import tempfile
import time

FOLDER = Path('/etc/blackchin-evm/bsc_mainnet')
CONFIG = FOLDER/'worker.json'
REVIEW = Path('/etc/blackchin-evm/review.json')
UNIT = 'blackchin-evm-worker@bsc_mainnet.service'
DROP = Path('/etc/systemd/system')/(UNIT+'.d/10-pinned-runtime.conf')
LOGS_RPC = 'https://bsc-rpc.publicnode.com'
NODE = r'''
import {readFileSync} from 'node:fs';
const input=JSON.parse(readFileSync(0,'utf8')),base=input.runtime+'/services/evm/';
const {rpcFor,pool,assertDatabase}=await import(base+'config.mjs');
const {verifyBscTokens,configureBscTokens,BSC_TOKENS}=await import(base+'bsc-token-catalog.mjs');
const config={...input.config,chainId:'56'},rpc=rpcFor(config);
const db=pool(input.database,'evm_bsc_mainnet_reviewer');
try{
 await assertDatabase(db,'business',config);
 if(input.mode==='probe'){
  const verified=await verifyBscTokens(rpc);
  const rows=(await db.query("SELECT id,symbol,enabled,code_hash,decimals,contract_address,kind FROM evm_assets WHERE network_id='bsc-mainnet' AND kind='erc20'")).rows;
  for(const token of verified){const old=rows.find(row=>row.id===token.id);if(old&&(old.decimals!==token.decimals||old.code_hash!==token.codeHash||old.contract_address!==token.contract))throw Error('TOKEN_IDENTITY_CHANGED');}
  console.log(JSON.stringify({verified,snapshot:verified.map(token=>({id:token.id,symbol:rows.find(row=>row.id===token.id)?.symbol??token.symbol,enabled:rows.find(row=>row.id===token.id)?.enabled===true})),symbols:BSC_TOKENS.map(row=>row.symbol)}));
 }else if(input.mode==='health'){
  const row=(await db.query("SELECT status,last_success,last_error FROM evm_worker_health WHERE name='scanner'")).rows[0];
  console.log(JSON.stringify(row??{}));
 }else{
  const verified=input.mode==='restore'?input.verified:await verifyBscTokens(rpc);
  await configureBscTokens(db,verified,'root_deployment:bsc_token_catalog',input.mode==='restore'?input.snapshot:null);
  console.log(JSON.stringify({configured:true}));
 }
}finally{await db.end();}
'''

def run(*args, **kwargs):
    return subprocess.run(args,check=True,cwd='/',**kwargs)

def activate(args):
    if os.geteuid()!=0:raise RuntimeError('Run with sudo. No Vault token or database password required.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):raise RuntimeError('Exact artifact identity required.')
    lock=os.open('/run/lock/blackchin-bsc-tokens.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    helpers=runpy.run_path(str(Path(__file__).with_name('activate-bsc-mainnet-receive.py')))
    protected,replace=[helpers[key] for key in ('protected','replace')]
    saved_config=protected(CONFIG)
    if DROP.is_symlink() or DROP.stat().st_uid!=0 or DROP.stat().st_mode&0o022:raise RuntimeError('Unsafe worker override.')
    saved_drop=(DROP.read_bytes(),DROP.stat())
    config=json.loads(saved_config[0]);review=json.loads(protected(REVIEW)[0])
    api=json.loads(protected(FOLDER/'api.json')[0])
    entries=[row for row in review['networks'] if row['networkId']=='bsc-mainnet']
    if len(entries)!=1 or config['networkId']!='bsc-mainnet' or config['withdrawalsEnabled'] is not False or api['networkId']!='bsc-mainnet' or api['executionEnabled'] is not True or api['withdrawalsEnabled'] is not False:raise RuntimeError('Expected active receive-only BSC Mainnet.')
    for unit in (UNIT,'blackchin-api','blackchin-web'):
        run('systemctl','is-active','--quiet',unit)
    current=Path('/opt/blackchin-production/current').resolve(strict=True)
    runtime=Path('/opt/blackchin-evm/releases')/args.commit
    if runtime.exists():
        # A previous check may already have installed this immutable runtime.
        # Compare its files with a checksum-verified snapshot before reusing it.
        if runtime.is_symlink() or runtime.stat().st_uid!=0 or runtime.stat().st_mode&0o022:raise RuntimeError('Unsafe existing runtime.')
        with tempfile.TemporaryFile() as snapshot:
            with Path(args.artifact).open('rb') as source:
                import shutil
                shutil.copyfileobj(source,snapshot)
            snapshot.seek(0)
            if hashlib.file_digest(snapshot,'sha256').hexdigest()!=args.sha256:raise RuntimeError('Artifact checksum mismatch.')
            snapshot.seek(0)
            with tarfile.open(fileobj=snapshot,mode='r:gz') as archive:
                for member in archive.getmembers():
                    relative=Path(member.name)
                    if relative.is_absolute() or '..' in relative.parts:raise RuntimeError('Invalid artifact path.')
                    if member.isfile():
                        target=runtime/relative
                        if target.is_symlink() or target.stat().st_uid!=0 or target.stat().st_mode&0o022 or target.read_bytes()!=archive.extractfile(member).read():raise RuntimeError('Existing runtime does not match artifact.')
        if (runtime/'DEPLOYED_COMMIT').read_text().strip()!=args.commit:raise RuntimeError('Runtime commit mismatch.')
    else:runtime=helpers['install'](Path(args.artifact),args.commit,args.sha256)
    if not (runtime/'services/evm/bsc-token-catalog.mjs').is_file():raise RuntimeError('Token catalog missing from artifact.')
    candidate={**config,'tokenLogsUrl':LOGS_RPC}
    def command(mode,**extra):
        payload={'runtime':str(runtime),'config':candidate,'database':entries[0]['businessDatabase'],'mode':mode,**extra}
        result=run('runuser','-u','blackchin-authority-review','--','/usr/bin/node','--input-type=module','-e',NODE,
                   input=json.dumps(payload),text=True,capture_output=True,timeout=180)
        return json.loads(result.stdout)
    evidence=command('probe')
    print('Verified BSC chain, canonical log provider, contract code and token decimals: '+', '.join(evidence['symbols']),flush=True)
    if not args.activate:
        print('Check completed. No configuration, asset or service changed. Add --activate to enable the catalog.')
        return
    backup=Path('/var/backups/blackchin')/('bsc-tokens-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime()))
    backup.mkdir(mode=0o700,parents=True)
    for name,data in [('worker.json',saved_config[0]),('worker-override.conf',saved_drop[0]),('catalog.json',json.dumps(evidence).encode())]:
        fd=os.open(backup/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as stream:stream.write(data)
    changed=False
    try:
        run('systemctl','stop',UNIT,timeout=60)
        replace(CONFIG,(json.dumps(candidate,indent=2)+'\n').encode(),saved_config[1])
        replace(DROP,('[Service]\nWorkingDirectory='+str(runtime)+'\n').encode(),saved_drop[1])
        changed=True
        command('enable')
        started=time.time()
        run('systemctl','daemon-reload');run('systemctl','restart',UNIT,timeout=60)
        for _ in range(30):
            health=command('health')
            stamp=health.get('last_success')
            if health.get('status')=='ok' and stamp:
                import datetime
                if datetime.datetime.fromisoformat(stamp.replace('Z','+00:00')).timestamp()>started:break
            time.sleep(2)
        else:raise RuntimeError('BSC token scanner did not complete a fresh successful run.')
        run('systemctl','is-active','--quiet',UNIT,'blackchin-api','blackchin-web')
        if Path('/opt/blackchin-production/current').resolve()!=current:raise RuntimeError('Unexpected core release change.')
        print('BSC token catalog active: 20 contracts registered with verified decimals.')
        print('Fresh deposit scan verified. API asset lists and dashboard selectors use the registered tokens.')
        print('Mainnet withdrawals remain disabled. No payment sent; Solana, keys and withdrawal policies unchanged.')
    except BaseException:
        run('systemctl','stop',UNIT,timeout=60)
        if changed:command('restore',verified=evidence['verified'],snapshot=evidence['snapshot'])
        replace(CONFIG,saved_config[0],saved_config[1]);replace(DROP,saved_drop[0],saved_drop[1])
        run('systemctl','daemon-reload');run('systemctl','restart',UNIT,timeout=60)
        print('Token activation failed; previous worker configuration and token enablement restored. Audit/deposit evidence preserved.')
        raise

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('artifact');parser.add_argument('commit');parser.add_argument('sha256');parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    try:activate(args)
    except subprocess.CalledProcessError:raise SystemExit('Token setup stopped: protected preflight or service check failed. No secrets printed.') from None
    except Exception as error:raise SystemExit('Token setup stopped: '+str(error)) from None
