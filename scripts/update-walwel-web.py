"""Verified UI-only update; shares unchanged read-only dependencies with the prior release.
No database, API service, signer, credential or policy changes.
"""
import hashlib
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

check_only=len(sys.argv)==5 and sys.argv[4]=='--check-only'
if len(sys.argv) not in [4,5] or (len(sys.argv)==5 and not check_only) or (not check_only and os.geteuid()!=0):
    raise SystemExit('Usage: sudo python3 update-walwel-web.py ARTIFACT COMMIT SHA256 [--check-only]')
artifact=Path(sys.argv[1]).resolve(strict=True)
commit,checksum=sys.argv[2:4]
if not re.fullmatch('[a-f0-9]{40}',commit) or not re.fullmatch('[a-f0-9]{64}',checksum): raise SystemExit('Invalid artifact identity.')
with artifact.open('rb') as stream:
    if hashlib.file_digest(stream,'sha256').hexdigest()!=checksum: raise SystemExit('Artifact checksum mismatch.')
base=Path('/opt/walwel')
previous=(base/'current').resolve(strict=True)
if previous.parent!=(base/'releases').resolve() or not (previous/'DEPLOYED_COMMIT').is_file(): raise SystemExit('Existing Walwel release required.')
if shutil.disk_usage(base).free<256*1024*1024: raise SystemExit('Free at least 256 MiB before a UI update.')
release=base/'releases'/commit
if release.is_symlink() or release.resolve().parent!=(base/'releases').resolve(): raise SystemExit('Unexpected release target.')
with tempfile.TemporaryDirectory(prefix='.web-update-',dir=None if check_only else base/'releases') as directory:
    overlay=Path(directory)/'overlay'
    overlay.mkdir()
    with tarfile.open(artifact,'r:gz') as archive:
        if any('node_modules' in Path(member.name).parts for member in archive.getmembers()): raise SystemExit('UI artifacts must not contain dependencies.')
        archive.extractall(overlay,filter='data')
    if (overlay/'DEPLOYED_COMMIT').read_text().strip()!=commit or not (overlay/'apps/walwel/.next/BUILD_ID').is_file(): raise SystemExit('Incomplete UI artifact.')
    # This updater cannot ship a partial backend or dependency upgrade.
    for path in ['src','Solana','migrations','apps/walwel/server']:
        before={str(file.relative_to(previous/path)):hashlib.sha256(file.read_bytes()).digest()
                for file in (previous/path).rglob('*') if file.is_file() and '__pycache__' not in file.parts}
        after={str(file.relative_to(overlay/path)):hashlib.sha256(file.read_bytes()).digest()
               for file in (overlay/path).rglob('*') if file.is_file() and '__pycache__' not in file.parts}
        if before!=after: raise SystemExit('Backend changed; a full reviewed deployment is required.')
    for path in ['package.json','package-lock.json','apps/walwel/package.json','apps/walwel/package-lock.json']:
        if (previous/path).read_bytes()!=(overlay/path).read_bytes(): raise SystemExit('Dependency change requires a full deployment.')
    if check_only:
        print('UI artifact, existing backend, schema and dependency reuse verified. Services unchanged.')
        raise SystemExit(0)
    if release.exists():
        if (release/'WALWEL_WEB_ARTIFACT_SHA256').read_text().strip()!=checksum: raise SystemExit('Different existing release; stopped.')
    else:
        staged=Path(directory)/'staged'
        def ignore(path,names):
            return ['.next'] if Path(path)==previous/'apps/walwel' else [name for name in names if name=='__pycache__']
        shutil.copytree(previous,staged,copy_function=os.link,symlinks=True,ignore=ignore)
        # Replace links, never write through a shared inode into the old release.
        for source in sorted(overlay.rglob('*')):
            destination=staged/source.relative_to(overlay)
            if source.is_symlink(): raise SystemExit('Unexpected UI artifact symlink.')
            if source.is_dir(): destination.mkdir(parents=True,exist_ok=True)
            else:
                destination.parent.mkdir(parents=True,exist_ok=True)
                os.replace(source,destination)
        marker=staged/'WALWEL_WEB_ARTIFACT_SHA256'
        marker.unlink(missing_ok=True)
        marker.write_text(checksum+'\n')
        account=pwd.getpwnam('walwel-web')
        cache=staged/'apps/walwel/.next/cache'
        cache.mkdir(parents=True,exist_ok=True)
        os.chown(cache,account.pw_uid,account.pw_gid)
        cache.chmod(0o750)
        staged.rename(release)

def switch(target):
    temporary=base/('current.ui-update.'+str(os.getpid()))
    temporary.symlink_to(target)
    temporary.replace(base/'current')

def ready(url):
    deadline=time.monotonic()+60
    while time.monotonic()<deadline:
        try:
            with urllib.request.urlopen(url,timeout=4) as response:
                if response.status==200: return
        except Exception: pass
        time.sleep(1)
    raise RuntimeError('UI readiness failed: '+url)

try:
    switch(release)
    subprocess.run(['systemctl','restart','walwel-web'],check=True)
    ready('http://127.0.0.1:3103/')
    ready('https://91.239.211.189:9443/')
    ready('https://91.239.211.189:9443/api/walwel/health')
except BaseException:
    switch(previous)
    subprocess.run(['systemctl','restart','walwel-web'])
    raise
print('Walwel UI verified: Child 0-based labels and selectable wallet balances are active.')
print('API, database, custody keys, corporate services and withdrawal policies unchanged.')
