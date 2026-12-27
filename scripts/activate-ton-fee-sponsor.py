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

def run(*args):
    return subprocess.run(args,check=True,text=True,capture_output=True,timeout=120,cwd='/')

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
                if root.parent not in [Path('/opt/blackchin-ton/releases'),Path('/opt/blackchin-production/releases'),Path('/opt/walwel/releases'),Path('/opt/blackchin-evm/releases'),Path('/opt/blackchin-tron/releases')]:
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
            try:
                for unit,names in FILES.items():
                    root=roots[unit]
                    target=root.parent/('ton-sponsor-'+unit+'-'+args.sha256[:12])
                    if not target.exists():
                        with tempfile.TemporaryDirectory(prefix='.ton-sponsor-',dir=root.parent) as stage:
                            app=Path(stage)/'release'
                            shutil.copytree(root,app,symlinks=True,copy_function=os.link)
                            for name in names:
                                destination=app/name
                                destination.parent.mkdir(parents=True,exist_ok=True)
                                destination.unlink(missing_ok=True)
                                shutil.copyfile(source/name,destination)
                                destination.chmod(0o644)
                                run('/usr/bin/node','--check',str(destination))
                            app.rename(target)
                    elif target!=root:
                        raise RuntimeError('Existing staged runtime requires inspection')
                    targets[unit]=target
                    drop=Path('/etc/systemd/system')/(unit+'.service.d/zzzzzzzzzzzzzz-ton-sponsor.conf')
                    if drop.is_symlink():raise RuntimeError('Unexpected symlink')
                    drops[drop]=drop.read_bytes() if drop.exists() else None
                    drop.parent.mkdir(parents=True,exist_ok=True)
                    drop.write_text('[Service]\nWorkingDirectory='+str(target)+'\n')
                    drop.chmod(0o644)
                run('systemctl','daemon-reload')
                run('systemctl','restart',*FILES)
                for attempt in range(25):
                    try:
                        run('/usr/sbin/runuser','-u','ton_mainnet_api','--','/usr/bin/node',
                            str(targets['blackchin-ton-api']/'services/ton/check.mjs'),
                            '--health','/etc/blackchin-ton/ton_mainnet/api.json')
                        run('systemctl','is-active','--quiet',*FILES)
                        if 'blackchin-api' in FILES:
                            import urllib.request
                            with urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=5) as response:
                                if not json.load(response).get('ready'):raise RuntimeError('Core readiness failed')
                        break
                    except (subprocess.CalledProcessError,OSError):
                        if attempt==24:raise
                        time.sleep(2)
            except BaseException:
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
