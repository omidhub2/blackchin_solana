#!/usr/bin/env python3
"""Deploy the reviewed Solana USDT read adapter into effective API runtimes."""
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
import urllib.request

FILES = {
 'blackchin-api': ['src/infrastructure/dependencies.js','src/core/balance/hd-balance.service.js','src/api/routes/tenant-wallet.routes.js'],
 'walwel-api': ['apps/walwel/server/multichain.mjs','apps/walwel/server/wallets.mjs']
}
def run(*args):
    return subprocess.run(args,check=True,timeout=120,capture_output=True,text=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('artifact',type=Path)
    parser.add_argument('sha256')
    parser.add_argument('--check-only',action='store_true')
    args=parser.parse_args()
    if not args.check_only and os.geteuid()!=0:
        parser.error('Activate with sudo.')
    with tempfile.TemporaryFile() as verified,args.artifact.open('rb') as original:
        shutil.copyfileobj(original,verified);verified.seek(0)
        if hashlib.file_digest(verified,'sha256').hexdigest()!=args.sha256:
            raise RuntimeError('Artifact checksum mismatch')
        verified.seek(0)
        with tempfile.TemporaryDirectory() as temporary,tarfile.open(fileobj=verified,mode='r:gz') as archive:
            allowed={'BASELINES.json',*[name for names in FILES.values() for name in names]}
            if any(not m.isfile() or m.name not in allowed or m.size>2000000 for m in archive.getmembers()):
                raise RuntimeError('Unexpected source archive')
            archive.extractall(temporary,filter='data')
            source=Path(temporary)
            baseline=json.loads((source/'BASELINES.json').read_text(encoding='utf-8'))
            previous={}
            for unit,names in FILES.items():
                root=Path(run('systemctl','show',unit,'-p','WorkingDirectory','--value').stdout.strip()).resolve(strict=True)
                if root.parent not in (Path('/opt/blackchin-production/releases'),Path('/opt/walwel/releases')):
                    raise RuntimeError('Unexpected effective runtime path')
                previous[unit]=root
                for name in names:
                    old=hashlib.sha256((root/name).read_bytes()).hexdigest()
                    new=hashlib.sha256((source/name).read_bytes()).hexdigest()
                    accepted=baseline[name] if isinstance(baseline[name],list) else [baseline[name]]
                    if old not in (*accepted,new):
                        raise RuntimeError('Runtime source has changed: '+name)
            if args.check_only:
                print('Source checksums and effective runtime baselines verified.')
                return
            drops={}
            try:
                for unit,names in FILES.items():
                    root=previous[unit]
                    target=root.parent/('solana-usdt-'+unit+'-'+args.sha256[:16])
                    if not target.exists():
                        with tempfile.TemporaryDirectory(prefix='.usdt-',dir=root.parent) as stage:
                            app=Path(stage)/'release'
                            shutil.copytree(root,app,symlinks=True,copy_function=os.link)
                            for name in names:
                                destination=app/name
                                destination.unlink()
                                shutil.copyfile(source/name,destination)
                                destination.chmod(0o644)
                            app.rename(target)
                    else:
                        for name in names:
                            if (target/name).read_bytes()!=(source/name).read_bytes():
                                raise RuntimeError('Existing staged runtime differs')
                    drop=Path('/etc/systemd/system')/(unit+'.service.d')/'zzzzzzzzzzzz-solana-usdt.conf'
                    if drop.is_symlink():raise RuntimeError('Unexpected override symlink')
                    drops[drop]=drop.read_bytes() if drop.exists() else None
                    drop.parent.mkdir(parents=True,exist_ok=True)
                    with tempfile.NamedTemporaryFile('w',dir=drop.parent,delete=False) as config:
                        config.write('[Service]\nWorkingDirectory='+str(target)+'\n')
                        replacement=Path(config.name)
                    replacement.chmod(0o644);replacement.replace(drop)
                run('systemctl','daemon-reload')
                run('systemctl','restart',*FILES)
                for _ in range(45):
                    try:
                        with urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=3) as response:
                            if json.load(response).get('ready'):break
                    except OSError:pass
                    time.sleep(1)
                else:raise RuntimeError('Core readiness failed')
                run('systemctl','is-active','--quiet',*FILES)
            except BaseException:
                for drop,data in drops.items():
                    if data is None:drop.unlink(missing_ok=True)
                    else:drop.write_bytes(data);drop.chmod(0o644)
                run('systemctl','daemon-reload');run('systemctl','restart',*FILES)
                raise
            print('Walwel single-HD creation policy and balance adapters active.')
if __name__=='__main__':
    main()
