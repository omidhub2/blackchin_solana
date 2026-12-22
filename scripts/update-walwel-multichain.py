#!/usr/bin/env python3
"""Upgrade Walwel and its private user-MFA adapters, retaining existing identities."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import shlex
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request

BASE=Path('/opt/walwel')
ENV=Path('/etc/walwel/api.env')
UNITS=('walwel-api','walwel-web')
SYSTEM_PATH='/usr/sbin:/usr/bin:/sbin:/bin'


def run(*args,**kwargs):
    executable=shutil.which(args[0],path=SYSTEM_PATH)
    if not executable:raise RuntimeError('Required system executable missing: '+args[0])
    args=(executable,*args[1:])
    return subprocess.run(args,cwd='/',check=True,**kwargs)


def sql(query):
    return run('runuser','-u','postgres','--','psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','walwel',input=query,text=True,capture_output=True).stdout.strip()


def protected(path):
    metadata=path.lstat()
    if path.is_symlink() or metadata.st_uid!=0 or metadata.st_mode&0o077:
        raise RuntimeError('Expected root-only protected configuration.')
    return path.read_bytes(),metadata


def replace(path,data,mode=0o644,group=0):
    path.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
    temporary=path.with_name(path.name+'.walwel-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as stream:
        stream.write(data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,0,group)
    temporary.replace(path)


def switch(target):
    path=BASE/('current.multichain-'+str(os.getpid()))
    path.symlink_to(target);path.replace(BASE/'current')


def wait(url,feature=False):
    for attempt in range(60):
        try:
            with urllib.request.urlopen(url,timeout=5) as response:
                if response.status==200 and (not feature or json.load(response).get('multichainEnabled') is True):return
        except Exception:pass
        if attempt%5==0:print('Waiting for Walwel '+('API capabilities' if feature else 'HTTPS/web')+'.',flush=True)
        time.sleep(2)
    raise RuntimeError('Walwel readiness deadline exceeded.')


def core_check(release,environment):
    values={}
    for line in environment.decode().splitlines():
        tokens=shlex.split(line,comments=True)
        if not tokens:continue
        if len(tokens)!=1 or '=' not in tokens[0]:raise RuntimeError('Unsupported environment format; configuration preserved.')
        key,value=tokens[0].split('=',1)
        if key in values:raise RuntimeError('Duplicate protected setting; configuration preserved.')
        values[key]=value
    probe=Path(__file__).with_name('walwel-core-probe.mjs').resolve()
    code=probe.read_text().replace('export async function runCoreProbe','async function runCoreProbe')+"\ntry{const{createCoreClient}=await import("+json.dumps((release/'apps/walwel/server/core.mjs').as_uri())+");process.exitCode=await runCoreProbe(createCoreClient,process.env);}catch(error){console.log(JSON.stringify({check:'probe_module',ok:false,error:typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:'PROBE_MODULE_FAILED'}));process.exitCode=1;}"
    child_env={'PATH':'/usr/bin:/bin',**{name:values[name] for name in ('WALWEL_CORE_URL','WALWEL_CORE_API_KEY','WALWEL_TENANT_ID')}}
    try:
        result=run('runuser','-u','walwel-api','--','/usr/bin/node','--input-type=module','-e',code,env=child_env,capture_output=True,text=True,timeout=120)
    except subprocess.CalledProcessError as error:
        result=error
    reports=0
    for line in result.stdout.splitlines():
        try:report=json.loads(line)
        except (ValueError,TypeError):continue
        if not isinstance(report,dict):continue
        allowed={'check','networkId','ok','identityValid','ready','executionReady','error','httpStatus'}
        if set(report)-allowed:continue
        print(json.dumps(report),flush=True);reports+=1
    if result.returncode:
        raise RuntimeError('Read-only core probe failed; see the sanitized checks above.' if reports else 'Core probe process failed before reporting any checks (exit '+str(result.returncode)+').')
    return values['WALWEL_TENANT_ID']



def main(args):
    if args.diagnose:
        if os.geteuid()!=0:raise RuntimeError('Read-only diagnostics require sudo to use the protected tenant configuration.')
        os.environ['PATH']=SYSTEM_PATH
        core_check((BASE/'current').resolve(strict=True),protected(ENV)[0])
        print('Read-only diagnostics complete. No service, schema or configuration changed.')
        return
    if not args.activate:
        print('Plan: verify Walwel artifact and unchanged identity/dependencies, back up its local database, apply additive schema v2, install exact guarded private user-MFA adapters, and restart the affected services. No wallet/payment or core policy change.')
        return
    if os.geteuid()!=0:raise RuntimeError('Run the verified upgrade with sudo. Existing protected settings are reused.')
    # Private probes have a deliberately minimal child environment. Resolve
    # system tools before applying it; runuser lives outside /usr/bin on Ubuntu.
    # The bundled core adapter also inherits this fixed system-only PATH.
    os.environ['PATH']=SYSTEM_PATH
    if not re.fullmatch('[a-f0-9]{40}',args.commit or '') or not re.fullmatch('[a-f0-9]{64}',args.sha256 or ''):raise RuntimeError('Exact artifact identity required.')
    descriptor=os.open('/run/lock/walwel-multichain.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(descriptor).st_uid!=0 or os.fstat(descriptor).st_mode&0o077:raise RuntimeError('Unsafe deployment lock.')
    fcntl.flock(descriptor,fcntl.LOCK_EX|fcntl.LOCK_NB)
    previous=(BASE/'current').resolve(strict=True)
    if previous.parent!=(BASE/'releases').resolve() or previous.stat().st_uid!=0 or previous.stat().st_mode&0o022:raise RuntimeError('Unexpected Walwel release.')
    target=BASE/'releases'/args.commit
    prepared=target.exists()
    if target.is_symlink() or prepared and (target.stat().st_uid!=0 or target.stat().st_mode&0o022 or (target/'WALWEL_MULTICHAIN_ARTIFACT_SHA256').read_text().strip()!=args.sha256):raise RuntimeError('Unexpected prepared release; preserved.')
    if target==previous:raise RuntimeError('Walwel already uses this release; do not activate it again.')
    environment,env_stat=protected(ENV)
    for unit in (*UNITS,'blackchin-api','blackchin-web'):
        run('systemctl','is-active','--quiet',unit)
    schema_checksum=hashlib.sha256((previous/'apps/walwel/server/schema.sql').read_bytes()).hexdigest()
    if sql('SELECT current_database();')!='walwel' or sql('SELECT checksum FROM walwel_schema_migrations WHERE version=1;')!=schema_checksum:raise RuntimeError('Original Walwel schema history mismatch.')
    owner=sql("SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='walwel_users'::regclass;")
    if not re.fullmatch('[a-z_][a-z0-9_]{0,62}',owner) or owner=='walwel_runtime':raise RuntimeError('Expected a separate Walwel schema owner.')
    drops={unit:Path('/etc/systemd/system')/(unit+'.service.d/zzzz-walwel-multichain.conf') for unit in UNITS}
    if any(path.exists() or path.is_symlink() for path in drops.values()):raise RuntimeError('Existing multichain override preserved.')
    backup=Path('/var/backups/walwel')/('multichain-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+str(os.getpid()))
    backup.mkdir(mode=0o700,parents=True)
    with tempfile.TemporaryDirectory(prefix='.walwel-multichain-',dir=BASE/'releases') as name:
        temporary=Path(name);overlay=temporary/'overlay';overlay.mkdir()
        with tempfile.TemporaryFile(dir=temporary) as snapshot:
            with Path(args.artifact).open('rb') as source:shutil.copyfileobj(source,snapshot)
            snapshot.seek(0)
            if hashlib.file_digest(snapshot,'sha256').hexdigest()!=args.sha256:raise RuntimeError('Artifact checksum mismatch.')
            snapshot.seek(0)
            with tarfile.open(fileobj=snapshot,mode='r:gz') as archive:
                members=archive.getmembers()
                if sum(member.size for member in members)>512*1024**2:raise RuntimeError('Unexpected artifact size.')
                if any('node_modules' in Path(m.name).parts for m in members):raise RuntimeError('Upgrade artifact must not replace dependencies.')
                archive.extractall(overlay,filter='data')
        if (overlay/'DEPLOYED_COMMIT').read_text().strip()!=args.commit or not(overlay/'apps/walwel/.next/BUILD_ID').is_file():raise RuntimeError('Incomplete build identity.')
        for path in ('package.json','package-lock.json','apps/walwel/package.json','apps/walwel/package-lock.json','apps/walwel/next.config.mjs','apps/walwel/proxy.ts','apps/walwel/server/auth.mjs','apps/walwel/server/core.mjs','apps/walwel/server/schema.sql'):
            if (previous/path).read_bytes()!=(overlay/path).read_bytes():raise RuntimeError('Unreviewed identity/dependency change: '+path)
        migration=(overlay/'apps/walwel/server/002_multichain.sql').read_text()
        checksum=hashlib.sha256(migration.encode()).hexdigest()
        installed=sql('SELECT checksum FROM walwel_schema_migrations WHERE version=2;')
        if installed and installed!=checksum:raise RuntimeError('Walwel multichain migration checksum mismatch.')
        if prepared:
            for relative in ('apps/walwel/app','apps/walwel/shared','apps/walwel/server','apps/walwel/.next'):
                def hashes(root):
                    return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in root.rglob('*') if p.is_file() and 'cache' not in p.relative_to(root).parts}
                if hashes(target/relative)!=hashes(overlay/relative):raise RuntimeError('Prepared release source differs from verified artifact.')
            core_check(target,environment)
        else:
            prepare_release(previous,target,overlay,args)
        match=re.findall(r'^WALWEL_TENANT_ID=(?:\"?)([0-9]+)(?:\"?)$',environment.decode(),re.M)
        if len(match)!=1:raise RuntimeError('Dedicated tenant identity missing.')
        # Deployment orchestration follows this reviewed checkout; application
        # bytes and source baselines remain pinned to the verified artifact.
        integration=runpy.run_path(str(Path(__file__).with_name('walwel_multichain_core.py').resolve()))['CoreIntegration'](overlay,args.commit,match[0],replace,backup)
    core_check(target,environment)
    replace(backup/'api.env',environment,0o600)
    dump=backup/'walwel-before.dump';fd=os.open(dump,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,'wb') as stream:run('runuser','-u','postgres','--','pg_dump','--format=custom','walwel',stdout=stream,stderr=subprocess.PIPE)
    lines=environment.decode().splitlines();flag='WALWEL_MULTICHAIN_ENABLED';matches=[i for i,line in enumerate(lines) if line.startswith(flag+'=')]
    if len(matches)>1:raise RuntimeError('Duplicate multichain flag; settings preserved.')
    if matches:lines[matches[0]]=flag+'=true'
    else:lines.append(flag+'=true')
    try:
        print('Updating Walwel and isolated user-MFA adapters. Brief maintenance; corporate approval policies remain in force.',flush=True)
        run('systemctl','stop',*UNITS,timeout=90)
        integration.activate()
        wait('http://127.0.0.1:3000/health/ready')
        print(integration.verify(),flush=True)
        if not installed:sql("BEGIN; SELECT pg_advisory_xact_lock(hashtext('walwel-schema-v2'));\n"+migration+"\nALTER TABLE walwel_asset_preferences OWNER TO \""+owner+"\";\nINSERT INTO walwel_schema_migrations(version,checksum) VALUES(2,'"+checksum+"'); COMMIT;")
        replace(ENV,('\n'.join(lines)+'\n').encode(),env_stat.st_mode&0o777,env_stat.st_gid)
        switch(target)
        replace(drops['walwel-api'],('[Service]\nWorkingDirectory='+str(target)+'\nExecStart=\nExecStart=/usr/bin/node apps/walwel/server/index.mjs\n').encode())
        replace(drops['walwel-web'],('[Service]\nWorkingDirectory='+str(target/'apps/walwel')+'\nReadWritePaths=\nReadWritePaths='+str(target/'apps/walwel/.next/cache')+'\n').encode())
        run('systemctl','daemon-reload');run('systemctl','start',*UNITS,timeout=90)
        wait('http://127.0.0.1:3102/api/walwel/health',feature=True)
        wait('http://127.0.0.1:3103/');wait('https://91.239.211.189:9443/')
        wait('https://91.239.211.189:9443/api/walwel/health',feature=True)
        for unit in ('blackchin-api','blackchin-web'):run('systemctl','is-active','--quiet',unit)
    except BaseException:
        subprocess.run(['systemctl','stop',*UNITS],cwd='/',timeout=90)
        try:integration.rollback()
        except Exception:print('Core adapter rollback requires inspection; original protected registries and runtime paths are backed up.')
        replace(ENV,environment,env_stat.st_mode&0o777,env_stat.st_gid);switch(previous)
        for path in drops.values():path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'],cwd='/');subprocess.run(['systemctl','restart',*UNITS],cwd='/',timeout=90)
        print('Walwel activation stopped. Previous Walwel runtime/settings restored. Additive schema and root-only backup preserved; no core policy or custody key changed.')
        raise
    print('Walwel active: Solana, BNB Smart Chain, Ethereum, TRON and Polygon. HD/Child wallets, supported token selection, balances, receive and MFA-confirmed transfers are available.')
    print('Walwel transfers use the customer Authenticator. Corporate independent approvals and network financial limits are preserved. Account recovery/MFA and keys preserved. No wallet, address or payment created by deployment.')


def prepare_release(previous,target,overlay,args):
    with tempfile.TemporaryDirectory(prefix='.walwel-stage-',dir=BASE/'releases') as name:
        temporary=Path(name)
        stage=temporary/'release'
        shutil.copytree(previous,stage,copy_function=os.link,symlinks=True,ignore=shutil.ignore_patterns('__pycache__'))
        # Only the Walwel app and pure network metadata/amount helpers are overlaid.
        for relative in ('apps/walwel/app','apps/walwel/shared','apps/walwel/server','apps/walwel/.next'):
            path=stage/relative
            if path.is_symlink():raise RuntimeError('Unexpected application directory symlink.')
            if path.exists():shutil.rmtree(path)
            shutil.copytree(overlay/relative,path,symlinks=False)
        for filename in ('catalog.js','amounts.js','canonical.js'):
            path=stage/'src/core/networks'/filename;path.parent.mkdir(parents=True,exist_ok=True)
            replace(path,(overlay/'src/core/networks'/filename).read_bytes())
        proof='src/infrastructure/security/walwel-transfer-proof.js'
        replace(stage/proof,(overlay/proof).read_bytes())
        replace(stage/'DEPLOYED_COMMIT',(args.commit+'\n').encode())
        replace(stage/'WALWEL_MULTICHAIN_ARTIFACT_SHA256',(args.sha256+'\n').encode())
        for path in [stage,*[p for rel in ('apps/walwel/app','apps/walwel/shared','apps/walwel/server','apps/walwel/.next') for p in (stage/rel).rglob('*')]]:
            if not path.is_symlink():path.chmod(0o755 if path.is_dir() else 0o644)
        cache=stage/'apps/walwel/.next/cache';cache.mkdir(parents=True,exist_ok=True)
        web=pwd.getpwnam('walwel-web');os.chown(cache,web.pw_uid,web.pw_gid);cache.chmod(0o750)
        stage.chmod(0o755);stage.rename(target)


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('artifact',nargs='?');parser.add_argument('commit',nargs='?');parser.add_argument('sha256',nargs='?');parser.add_argument('--diagnose',action='store_true');parser.add_argument('--activate',action='store_true')
    try:main(parser.parse_args())
    except subprocess.CalledProcessError:raise SystemExit('Walwel upgrade stopped by a validation/service check. No private process output or credentials printed.') from None
    except Exception as error:raise SystemExit('Walwel upgrade stopped: '+str(error)) from None
