#!/usr/bin/env python3
"""Read only. Print aggregate security and health data without identifiers."""
import json, os, re, subprocess, shlex, urllib.request, time
from pathlib import Path

def run(*cmd):
    return subprocess.check_output(cmd,stderr=subprocess.DEVNULL,text=True,timeout=45)

def report(name,fn):
    try:
        print(json.dumps({name:fn()}),flush=True)
    except Exception as exc:
        print(json.dumps({name:'unavailable','reason':type(exc).__name__}),flush=True)

def ssh():
    config=dict(line.split(' ',1) for line in run('/usr/sbin/sshd','-T').splitlines() if ' ' in line)
    return {k:config.get(k) for k in ['passwordauthentication','permitrootlogin','pubkeyauthentication','maxauthtries','kbdinteractiveauthentication']}

def journal():
    lines=run('journalctl','-t','sshd','--since','7 days ago','--no-pager','-q','-o','cat').splitlines()
    return {k:sum(k in line for line in lines) for k in ['Accepted publickey','Accepted password','Failed password','Invalid user','Accepted publickey for root']} | {'lines':len(lines)}

def accepted_keys():
    import base64, hashlib
    known=set()
    for line in Path('/home/blackchin/.ssh/authorized_keys').read_text().splitlines():
        if line.strip().startswith('#'):continue
        match=re.search(r'(?:^|\s)(?:ssh-|ecdsa-|sk-)[^ ]+ +([a-zA-Z0-9+/=]+)',line)
        if match:
            digest=hashlib.sha256(base64.b64decode(match[1],validate=True)).digest()
            known.add(base64.b64encode(digest).decode().rstrip('='))
    lines=run('journalctl','-t','sshd','--since','7 days ago','--no-pager','-q','-o','cat').splitlines()
    successes=[line for line in lines if 'Accepted publickey for ' in line]
    keys=[line.rsplit('SHA256:',1)[-1].split()[0] for line in successes if 'Accepted publickey for blackchin ' in line and 'SHA256:' in line]
    return dict(currentKeys=len(known),distinctObserved=len(set(keys)),unmatched=sum(k not in known for k in keys),otherUserOrFormat=len(successes)-len(keys))

def backups():
    files=[p for p in Path('/var/backups/blackchin').rglob('*') if p.is_file() and not p.is_symlink() and p.suffix in {'.dump','.age','.sql','.gz'}]
    return {'candidates':len(files),'newestHours':round((time.time()-max(p.stat().st_mtime for p in files))/3600,1) if files else None,'worldReadable':sum(bool(p.stat().st_mode&4) for p in files),'encryptedAgeFiles':sum(p.suffix=='.age' for p in files)}

def workers(family,db):
    sql=f"SELECT json_agg(json_build_array(name,status,round(extract(epoch from now()-last_success)))) FROM {family}_worker_health"
    return json.loads(run('/usr/sbin/runuser','-u','postgres','--','psql','-XqAt','-v','ON_ERROR_STOP=1','-d',db,'-c','BEGIN READ ONLY; '+sql+'; COMMIT;'))

def lag(n,db):
    wd=Path(run('systemctl','show','blackchin-evm-worker@'+n+'_mainnet','-p','WorkingDirectory','--value').strip())
    module=(wd/'services/evm/config.mjs').resolve(strict=True)
    if not module.is_relative_to('/opt/blackchin-evm/releases'):raise ValueError()
    cursor=run('/usr/sbin/runuser','-u','postgres','--','psql','-XqAt','-v','ON_ERROR_STOP=1','-d',db,'-c','BEGIN READ ONLY; SELECT height FROM evm_scanner_cursor; COMMIT;')
    code="const {rpcFor}=await import(process.argv[1]);const rpc=rpcFor(JSON.parse((await import('node:fs')).readFileSync(0,'utf8')));await rpc.verifyNetworkIdentity();console.log(String(await rpc.finalizedHeight()))"
    result=subprocess.run(['/usr/sbin/runuser','-u','evm_'+n+'_mainnet_worker','--','/usr/bin/node','--input-type=module','-e',code,module.as_uri()],input=Path('/etc/blackchin-evm/'+n+'_mainnet/worker.json').read_bytes(),capture_output=True,timeout=40,check=True,cwd='/')
    gap=int(result.stdout)-int(cursor)
    return {'height':int(cursor),'finalized':int(result.stdout),'lag':gap,'reviewLagOver100':gap>100}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):return None

def health(network):
    settings={}
    for line in Path('/etc/walwel/api.env').read_text().splitlines():
        fields=shlex.split(line,comments=True)
        if len(fields)==1 and '=' in fields[0]:
            key,value=fields[0].split('=',1)
            settings[key]=value
    base='http://127.0.0.1:3000/api/v1/tenant'
    if settings['WALWEL_CORE_URL'].rstrip('/')!=base:raise ValueError()
    request=urllib.request.Request(base+'/networks/'+network+'/health',headers={'X-API-Key':settings['WALWEL_CORE_API_KEY']})
    with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(request,timeout=12) as res:
        data=json.load(res)
    if data['networkId']!=network:raise ValueError()
    return {k:data[k] for k in ['ready','executionReady','withdrawalsEnabled','scannerLagBlocks'] if k in data and re.fullmatch(r'True|False|-?[0-9]{1,24}',str(data[k]))}

if __name__=='__main__':
    if os.geteuid()!=0:raise SystemExit('Root required for protected audit sources')
    report('sshDefaults',ssh)
    report('ssh7Days',journal)
    report('sshKeyComparison7Days',accepted_keys)
    report('backups',backups)
    report('firewall',lambda:run('/usr/sbin/ufw','status').splitlines()[0])
    report('core',lambda:json.load(urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=10))['ready'])
    for n in ['bsc','ethereum','polygon','ton','tron']:
        family=n if n in ('ton','tron') else 'evm'
        db='blackchin_'+('evm_' if family=='evm' else '')+n+'_mainnet'
        report(n+'Workers',lambda:workers(family,db))
        if family=='evm':report(n+'Cursor',lambda:lag(n,db))
        report(n,lambda:health(n+'-mainnet'))
