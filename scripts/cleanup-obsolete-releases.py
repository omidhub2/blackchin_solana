#!/usr/bin/env python3
"""Remove only unreferenced hash-named releases; never data/config/backups."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess

BASES = tuple(Path(p) for p in ('/opt/blackchin-production/releases', '/opt/walwel/releases', '/opt/blackchin-evm/releases'))
CURRENT = tuple(base.parent / 'current' for base in BASES)
PATTERN = re.compile(r'/opt/(?:blackchin-production|walwel|blackchin-evm)/releases/[a-f0-9]{40}(?=/|\s|[;}]|$)')


def reference(path):
    value = str(path)
    match = PATTERN.search(value)
    return Path(match[0]) if match else None


def required():
    keep = set()
    for base, current in zip(BASES, CURRENT):
        target = current.resolve(strict=True)
        if target.parent != base or not re.fullmatch('[a-f0-9]{40}', target.name):
            raise RuntimeError('Unexpected current release; stopped.')
        keep.add(target)
    listing = subprocess.run(['systemctl', 'list-units', '--type=service', '--state=active', '--no-legend', '--plain'], check=True, capture_output=True, text=True)
    units = [line.split()[0] for line in listing.stdout.splitlines() if line.strip()]
    if not units:
        raise RuntimeError('Active service inventory unavailable; stopped.')
    details = subprocess.run(['systemctl', 'show', *units, '-p', 'WorkingDirectory', '-p', 'ExecStart', '-p', 'ReadOnlyPaths', '-p', 'ReadWritePaths', '-p', 'Environment', '-p', 'EnvironmentFiles'], check=True, capture_output=True, text=True)
    keep.update(Path(value) for value in PATTERN.findall(details.stdout))
    # Inspect only release references; never print environment contents or secrets.
    for line in details.stdout.splitlines():
        match = re.match(r'EnvironmentFiles=(/\S+)', line)
        if match:
            try:
                keep.update(Path(value) for value in PATTERN.findall(Path(match[1]).read_text()))
            except PermissionError:
                if os.geteuid() == 0:
                    raise RuntimeError('Cannot inspect an active environment file; stopped.') from None
            except FileNotFoundError:
                pass
    for process in Path('/proc').iterdir():
        if process.name.isdigit():
            for name in ('cwd', 'exe'):
                try:
                    value = reference(os.readlink(process / name))
                    if value:
                        keep.add(value)
                except OSError:
                    pass
    pending = list(keep)
    while pending:
        root = pending.pop()
        for parent, directories, files in os.walk(root, followlinks=False):
            directories[:] = [name for name in directories if not (name == 'cache' and '.next' in Path(parent).parts)]
            for name in directories + files:
                path = Path(parent) / name
                if path.is_symlink():
                    value = reference(path.resolve())
                    if value and value not in keep:
                        keep.add(value)
                        pending.append(value)
    return keep


def contains_private_material(root):
    for parent, directories, files in os.walk(root, followlinks=False):
        directories[:] = [name for name in directories if name not in ('node_modules', '.git', '.next')]
        for name in files:
            if name in ('.env', '.env.local', '.env.production', 'api.env', 'migrator.env', 'wallets.json') or name.endswith(('.gpg', '.key', '.pem', '.p12', '.db', '.sqlite', '.sqlite3')):
                return True
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--delete', action='store_true')
    args = parser.parse_args()
    if args.delete and os.geteuid() != 0:
        raise SystemExit('Use sudo with --delete.')
    keep = required()
    candidates = []
    for base in BASES:
        if base.is_symlink() or base.resolve() != base:
            raise RuntimeError('Unexpected release root; stopped.')
        for path in base.iterdir():
            if path.is_dir() and not path.is_symlink() and re.fullmatch('[a-f0-9]{40}', path.name) and path not in keep:
                if contains_private_material(path):
                    print('PRESERVED private-material candidate: ' + str(path))
                else:
                    candidates.append(path)
    for path in sorted(keep):
        print('REQUIRED ' + str(path))
    for path in candidates:
        print(('DELETE ' if args.delete else 'CANDIDATE ') + str(path), flush=True)
    if not args.delete:
        print('Read-only preview. No files removed.')
        return
    before = shutil.disk_usage('/').free
    # Recheck the live graph immediately before deletion; never follow a release symlink.
    live = required()
    removed = 0
    for path in candidates:
        if path in live:
            continue
        if path.is_symlink() or path.resolve() != path or path.parent not in BASES:
            raise RuntimeError('Deletion target changed; stopped.')
        shutil.rmtree(path)
        removed += 1
    subprocess.run(['apt-get', 'clean'], check=True)
    print('Removed obsolete releases: ' + str(removed))
    print('Actual free-space increase bytes=' + str(shutil.disk_usage('/').free - before))
    subprocess.run(['df', '-h', '/'], check=True)
    subprocess.run(['systemctl', 'is-active', 'blackchin-api', 'blackchin-web', 'blackchin-signer', 'blackchin-authority', 'blackchin-webhook-demo', 'walwel-api', 'walwel-web'], check=True)


if __name__ == '__main__':
    main()
