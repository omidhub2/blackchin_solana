#!/usr/bin/env python3
"""Install source overlays for TON V5 sponsorship with rollback."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import time

TON_FILES = ['services/ton/wallet.mjs','services/ton/execution.mjs',
             'services/ton/engine.mjs','services/ton/chain-evidence.mjs']
FILES = {unit: TON_FILES for unit in ['blackchin-ton-api','blackchin-ton-worker',
          'blackchin-ton-signer','blackchin-dashboard-authority-review']}
FILES['walwel-api'] = ['apps/walwel/server/multichain.mjs']

RELEASE_PARENTS = tuple(Path('/opt') / product / 'releases' for product in
    ['blackchin-ton', 'blackchin-production', 'walwel', 'blackchin-evm', 'blackchin-tron'])

def copy_overlay_file(app, name, source, allowed_roots=RELEASE_PARENTS):
    """Break parent directory symlinks and file hardlinks before replacing a file."""
    relative = Path(name)
    if relative.is_absolute() or '..' in relative.parts or not relative.parts:
        raise RuntimeError('Invalid overlay path')
    directory = app
    for part in relative.parts[:-1]:
        directory = directory / part
        if directory.is_symlink():
            original = directory.resolve(strict=True)
            if not original.is_dir() or not any(original.is_relative_to(base.resolve()) for base in allowed_roots):
                raise RuntimeError('Overlay directory link leaves release storage')
            with tempfile.TemporaryDirectory(prefix='.materialize-', dir=directory.parent) as stage:
                replacement = Path(stage) / 'directory'
                shutil.copytree(original, replacement, symlinks=True, copy_function=os.link)
                directory.unlink()
                replacement.rename(directory)
        else:
            directory.mkdir(exist_ok=True)
    destination = app / relative
    destination.unlink(missing_ok=True)
    shutil.copyfile(source, destination)
    destination.chmod(0o644)
    return destination


def run(*args):
    return subprocess.run(args,check=True,text=True,capture_output=True,timeout=120,cwd='/')

def review_listeners():
    pid=run('systemctl','show','blackchin-dashboard-authority-review','-p','MainPID','--value').stdout.strip()
    if not pid.isdecimal() or pid=='0':
        return set()
    sockets=run('ss','-lntpH').stdout.splitlines()
    return {line.split()[3] for line in sockets if len(line.split())>=4 and 'pid='+pid+',' in line}


def verify_staged_overlay(target, source, names):
    for name in names:
        candidate=target/name
        if candidate.is_symlink() or not candidate.is_file() or hashlib.sha256(candidate.read_bytes()).digest()!=hashlib.sha256((source/name).read_bytes()).digest():
            raise RuntimeError('STAGED_SOURCE_MISMATCH')
        run('/usr/bin/node','--check',str(candidate))


def core_readiness():
    import urllib.request
    import urllib.error
    try:
        response=urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=5)
    except urllib.error.HTTPError as error:
        if error.code!=503:raise
        error.close()
        raise RuntimeError("CORE_READINESS_PENDING") from None
    with response:
        result=json.load(response)
    if result.get('ready') is not True:
        raise RuntimeError('CORE_READINESS_PENDING')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('artifact',type=Path)
    parser.add_argument('sha256')
    parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    if args.activate and os.geteuid()!=0:
        raise RuntimeError('Sudo required')
    with tempfile.TemporaryFile() as verified:
        with args.artifact.open('rb') as original:
            shutil.copyfileobj(original,verified)
        verified.seek(0)
        if hashlib.file_digest(verified,'sha256').hexdigest()!=args.sha256:
            raise RuntimeError('Artifact checksum mismatch')
        verified.seek(0)
        with tempfile.TemporaryDirectory() as temporary,tarfile.open(fileobj=verified,mode='r:gz') as archive:
            allowed={'BASELINES.json',*(name for names in FILES.values() for name in names)}
            members=archive.getmembers()
            if len(members)!=len(allowed) or {m.name for m in members}!=allowed or any(not m.isfile() or m.size>2000000 for m in members):
                raise RuntimeError('Invalid source archive')
            archive.extractall(temporary,filter='data')
            source=Path(temporary)
            baselines=json.loads((source/'BASELINES.json').read_text())
            roots={}
            for unit,names in FILES.items():
                root=Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value').stdout.strip()).resolve(strict=True)
                if root.parent not in RELEASE_PARENTS:
                    raise RuntimeError('Unexpected effective release')
                roots[unit]=root
                for name in names:
                    old=hashlib.sha256((root/name).read_bytes()).hexdigest() if (root/name).exists() else None
                    new=hashlib.sha256((source/name).read_bytes()).hexdigest()
                    if old not in [baselines[unit][name],new]:
                        raise RuntimeError('Runtime source changed')
            print('Source baselines verified for all selected service runtimes.',flush=True)
            if not args.activate:
                print('Check completed. Add --activate to install.')
                return
            drops={}
            targets={}
            review_unit='blackchin-dashboard-authority-review'
            required_listeners=review_listeners() if review_unit in FILES else set()
            if review_unit in FILES and any(name.startswith('services/ton/') for name in FILES[review_unit]):
                required_listeners.add('127.0.0.1:3503')
            phase='stage_sources'
            try:
                for unit,names in FILES.items():
                    root=roots[unit]
                    target=root.parent/('ton-sponsor-'+unit+'-'+args.sha256[:12])
                    if not target.exists():
                        with tempfile.TemporaryDirectory(prefix='.ton-sponsor-',dir=root.parent) as stage:
                            app=Path(stage)/'release'
                            shutil.copytree(root,app,symlinks=True,copy_function=os.link)
                            for name in names:
                                destination=copy_overlay_file(app,name,source/name)
                                run('/usr/bin/node','--check',str(destination))
                            app.rename(target)
                    elif target!=root:
                        if target.is_symlink() or target.stat().st_uid!=0:
                            raise RuntimeError('UNTRUSTED_STAGED_RUNTIME')
                        verify_staged_overlay(target,source,names)
                    if unit == 'blackchin-dashboard-authority-review' and any(name.startswith('services/ton/') for name in names):
                        # Syntax checks cannot detect a missing relative import through a directory symlink.
                        service_user=run('systemctl','show',unit,'-p','User','--value').stdout.strip()
                        if service_user != 'blackchin-authority-review':
                            raise RuntimeError('Unexpected review service identity')
                        run('/usr/sbin/runuser','-u',service_user,'--','/usr/bin/node',
                            '--input-type=module','-e','await import(process.argv[1]);',
                            (target/'services/ton/review.mjs').as_uri())
                    targets[unit]=target
                    drop=Path('/etc/systemd/system')/(unit+'.service.d/zzzzzzzzzzzzzz-ton-sponsor.conf')
                    if drop.is_symlink():raise RuntimeError('Unexpected symlink')
                    drops[drop]=drop.read_bytes() if drop.exists() else None
                    drop.parent.mkdir(parents=True,exist_ok=True)
                    drop.write_text('[Service]\nWorkingDirectory='+str(target)+'\n')
                    drop.chmod(0o644)
                run('systemctl','daemon-reload')
                phase='restart_services'
                run('systemctl','restart',*FILES)
                # The Solana scanner's first pass can take longer than the old
                # 50-second window. Keep full readiness mandatory while warming up.
                for attempt in range(150):
                    try:
                        phase='ton_readiness'
                        run('/usr/sbin/runuser','-u','ton_mainnet_api','--','/usr/bin/node',
                            str(Path(run('systemctl','show','blackchin-ton-api','-p','WorkingDirectory','--value').stdout.strip())/'services/ton/check.mjs'),
                            '--health','/etc/blackchin-ton/ton_mainnet/api.json')
                        phase='service_active'
                        for unit,target in targets.items():
                            run('systemctl','is-active','--quiet',unit)
                            if Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value').stdout.strip()).resolve()!=target:
                                raise RuntimeError('RUNTIME_PATH_MISMATCH')
                        phase='review_listeners'
                        if required_listeners and not required_listeners.issubset(review_listeners()):
                            raise RuntimeError('Private network review listeners are not all ready')
                        if 'blackchin-api' in FILES:
                            phase='core_readiness'
                            core_readiness()
                        break
                    except (subprocess.CalledProcessError,OSError,RuntimeError):
                        if attempt%10==0:
                            print(json.dumps({'check':'runtime_readiness','phase':phase,'attempt':attempt+1,'ready':False}),flush=True)
                        if attempt==149:raise
                        time.sleep(2)
            except BaseException:
                print(json.dumps({'check':'runtime_activation','phase':phase,'ok':False,'restoringPreviousRuntime':True}),flush=True)
                for drop,old in drops.items():
                    if old is None:drop.unlink(missing_ok=True)
                    else:drop.write_bytes(old)
                run('systemctl','daemon-reload')
                run('systemctl','restart',*FILES)
                raise
            print('Selected runtime update active. No payment submitted.')

if __name__=='__main__':
    try:main()
    except Exception:raise SystemExit('TON sponsorship activation stopped by a validation check. Private output suppressed.')
