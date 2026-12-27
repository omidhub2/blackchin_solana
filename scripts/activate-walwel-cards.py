#!/usr/bin/env python3
"""Activate the Walwel glass-card build in the current TON release."""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request

UNIT = 'walwel-web.service'
DROP = Path('/etc/systemd/system') / (UNIT + '.d') / 'zzzzzzzzzzz-walwel-cards.conf'
BASE = Path('/opt/blackchin-ton/releases')

def run(*command):
    subprocess.run(command, check=True, timeout=90)

def ready():
    for _ in range(20):
        try:
            with urllib.request.urlopen('https://91.239.211.189:9443/', timeout=4) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError('Walwel web readiness failed.')

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('artifact', type=Path)
    parser.add_argument('sha256')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    if not args.check_only and os.geteuid() != 0:
        parser.error('Activate with sudo.')
    if not re.fullmatch('[a-f0-9]{64}', args.sha256):
        parser.error('Expected SHA256.')
    previous = Path(subprocess.check_output(
        ['systemctl', 'show', UNIT, '-p', 'WorkingDirectory', '--value'], text=True
    ).strip()).resolve(strict=True)
    if previous.parent.name != 'apps' or previous.parent.parent.parent != BASE:
        raise RuntimeError('Expected Walwel under the active TON release.')
    target = previous.parent / ('walwel-cards-' + args.sha256[:16])
    with tempfile.TemporaryFile() as verified, args.artifact.open('rb') as source:
        shutil.copyfileobj(source, verified)
        verified.seek(0)
        if hashlib.file_digest(verified, 'sha256').hexdigest() != args.sha256:
            raise RuntimeError('Artifact checksum mismatch.')
        verified.seek(0)
        with tarfile.open(fileobj=verified, mode='r:gz') as archive:
            members = archive.getmembers()
            for member in members:
                path = PurePosixPath(member.name)
                if (path.parts[:1] != ('.next',) and path.parts[:2] != ('public', 'networks') and path.as_posix() != 'public/theme-init.js') or '..' in path.parts or not (member.isfile() or member.isdir()):
                    raise RuntimeError('Unexpected artifact member.')
            if '.next/BUILD_ID' not in {member.name for member in members}:
                raise RuntimeError('Missing Next.js build.')
            if args.check_only:
                print('Walwel build checksum and contents verified. Active web path: ' + str(previous))
                return
            if previous == target:
                ready()
                print('Walwel network cards are already active.')
                return
            if target.exists() or target.is_symlink():
                raise RuntimeError('A staged UI already exists. Inspect it before retrying.')
            with tempfile.TemporaryDirectory(prefix='.walwel-cards-', dir=previous.parent) as stage:
                app = Path(stage) / 'app'
                shutil.copytree(previous, app, symlinks=True, copy_function=os.link,
                                ignore=lambda path, names: ['.next'] if Path(path) == previous else [])
                for member in members:
                    destination = app / member.name
                    if member.isfile() and destination.exists():
                        destination.unlink()
                archive.extractall(app, members=members, filter='data')
                cache = app / '.next/cache'
                cache.mkdir(mode=0o750, exist_ok=True)
                account = pwd.getpwnam('walwel-web')
                os.chown(cache, account.pw_uid, account.pw_gid)
                app.rename(target)
    prior = DROP.read_bytes() if DROP.exists() else None
    try:
        with tempfile.NamedTemporaryFile('w', dir=DROP.parent, delete=False) as config:
            config.write(f'[Service]\nWorkingDirectory={target}\nReadWritePaths=\nReadWritePaths={target}/.next/cache\n')
            temporary = Path(config.name)
        temporary.chmod(0o644)
        temporary.replace(DROP)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', UNIT)
        ready()
    except BaseException:
        if prior is None:
            DROP.unlink(missing_ok=True)
        else:
            DROP.write_bytes(prior)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', UNIT)
        raise
    print('Walwel network cards active. HTTPS returned HTTP 200.')

if __name__ == '__main__':
    main()
