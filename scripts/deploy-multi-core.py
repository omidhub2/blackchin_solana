"""Routine multi_core upgrade with unchanged dependencies and protected Solana code.
Root activation uses the existing protected migrator file, never prompts for keys.
"""
import argparse
from contextlib import ExitStack
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request

from migration_credentials import read_migrator_env
from multi_core_release import BASES, current_release, verify_artifact, verify_dependencies, verify_protected_code

UNITS = ['blackchin-api', 'blackchin-web', 'walwel-api', 'walwel-web']
FLAG = Path('/etc/blackchin-production/multi-core.env')
DROPIN = Path('/etc/systemd/system/blackchin-api.service.d/93-multi-core.conf')


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def atomic_write(path, data, mode=0o644):
    if path.is_symlink():
        raise ValueError('Refusing symlink configuration.')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.multi-core-' + str(os.getpid()))
    with temporary.open('xb') as stream:
        os.fchmod(stream.fileno(), mode)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def switch(base, target):
    link = base / ('current.multi-core-' + str(os.getpid()))
    link.symlink_to(target)
    link.replace(base / 'current')


def stage(source, base, previous, commit, checksum):
    import pwd
    target = base / 'releases' / commit
    if target.is_symlink() or target.resolve().parent != (base / 'releases').resolve():
        raise ValueError('Unexpected release target.')
    if target.exists():
        if (target / 'MULTI_CORE_ARTIFACT_SHA256').read_text().strip() != checksum:
            raise ValueError('Different artifact already occupies the release directory.')
        return target
    with tempfile.TemporaryDirectory(prefix='.multi-core-stage-', dir=base / 'releases') as temporary:
        staged = Path(temporary) / 'release'
        def ignore(path, names):
            if Path(path) in [previous / 'apps/wallet-web', previous / 'apps/walwel']:
                return ['.next']
            return ['__pycache__'] if '__pycache__' in names else []
        shutil.copytree(previous, staged, copy_function=os.link, symlinks=True, ignore=ignore)
        for item in sorted(source.rglob('*')):
            destination = staged / item.relative_to(source)
            if item.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
            elif item.is_file():
                destination.parent.mkdir(parents=True, exist_ok=True)
                temporary_file = destination.with_name(destination.name + '.replace-' + str(os.getpid()))
                shutil.copyfile(item, temporary_file)
                temporary_file.chmod(0o755 if item.stat().st_mode & 0o111 else 0o644)
                temporary_file.replace(destination)  # Break the shared inode before changing content.
            else:
                raise ValueError('Unsupported overlay item.')
        for name in ['WALWEL_WEB_ARTIFACT_SHA256', 'MULTI_CORE_ARTIFACT_SHA256']:
            (staged / name).unlink(missing_ok=True)
        (staged / 'MULTI_CORE_ARTIFACT_SHA256').write_text(checksum + '\n')
        for directory in [staged, *[path for path in staged.rglob('*') if path.is_dir() and not path.is_symlink()]]:
            directory.chmod(0o755)
        for app, user in [('apps/wallet-web', 'blackchin-web'), ('apps/walwel', 'walwel-web')]:
            cache = staged / app / '.next/cache'
            cache.mkdir(parents=True, exist_ok=True)
            account = pwd.getpwnam(user)
            os.chown(cache, account.pw_uid, account.pw_gid)
            cache.chmod(0o750)
        staged.rename(target)
    return target


def ready(url):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=4) as response:
                if response.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('Readiness failed: ' + url)


def preflight(release, readiness=False):
    command = ['runuser', '-u', 'blackchin', '--', '/usr/bin/node']
    for path in ['api.env', 'api-remote.env', 'unified-review.env', 'walwel.env']:
        file = Path('/etc/blackchin-production') / path
        if file.is_file():
            command.append('--env-file=' + str(file))
    command.append(str(release / 'scripts/mainnet-preflight.mjs'))
    if readiness:
        command.append('--readiness')
    run(*command, cwd=release)


def activate(source, commit, checksum, previous):
    # All configuration and migrations are checked while existing services still run.
    for path in [FLAG, DROPIN]:
        if path.is_symlink():
            raise ValueError('Unexpected configuration symlink.')
    for unit in UNITS:
        run('systemctl', 'is-active', '--quiet', unit)
    for release in previous:
        for path in ['.env', 'apps/wallet-web/.env.local', 'apps/walwel/.env.local']:
            if (release / path).exists():
                raise ValueError('Runtime secrets must remain outside releases.')
    releases = [stage(source, base, old, commit, checksum) for base, old in zip(BASES, previous)]
    core, walwel = releases
    environment = os.environ.copy()
    environment['MULTI_CORE_MIGRATOR_URL'] = read_migrator_env()  # No interactive fallback.
    command = ['/usr/bin/node', '--env-file=/etc/blackchin-production/api.env', str(core / 'scripts/multi-core-migration.mjs')]
    run(*command, '--check-only', env=environment, cwd=core)
    run('/usr/bin/node', str(walwel / 'infra/walwel/check-config.mjs'), '--inspect', cwd=walwel)
    backup = Path('/var/backups/blackchin') / ('multi-core-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
    backup.mkdir(mode=0o700, parents=True, exist_ok=False)
    atomic_write(backup / 'previous-core', (str(previous[0]) + '\n').encode(), 0o600)
    atomic_write(backup / 'previous-walwel', (str(previous[1]) + '\n').encode(), 0o600)
    saved = {}
    for path in [FLAG, DROPIN]:
        saved[path] = (path.read_bytes(), path.stat().st_mode & 0o777) if path.exists() else None
        if saved[path] is not None:
            atomic_write(backup / path.name, saved[path][0], 0o600)
    run(*command, '--apply', env=environment, cwd=core)
    environment.pop('MULTI_CORE_MIGRATOR_URL', None)
    preflight(core)
    run('nginx', '-t')
    changed = False
    try:
        changed = True
        atomic_write(FLAG, b'MULTI_CORE_PROFILE_DRAFTS_ENABLED=true\n')
        atomic_write(DROPIN, ('[Service]\nEnvironmentFile=' + str(FLAG) + '\n').encode())
        run('systemctl', 'daemon-reload')
        print('Restarting only the core and Walwel API/web services. Custody and private identities remain running.', flush=True)
        run('systemctl', 'stop', *UNITS, timeout=120)
        for base, release in zip(BASES, releases):
            switch(base, release)
        run('systemctl', 'reset-failed', *UNITS)
        run('systemctl', 'start', 'blackchin-api', 'blackchin-web', timeout=120)
        ready('http://127.0.0.1:3000/health/ready')
        run('systemctl', 'start', 'walwel-api', 'walwel-web', timeout=120)
        for url in ['http://127.0.0.1:3001/login', 'http://127.0.0.1:3102/api/walwel/health',
                    'http://127.0.0.1:3103/', 'https://91.239.211.189/login',
                    'https://91.239.211.189:9443/', 'https://91.239.211.189:9443/api/walwel/health']:
            ready(url)
        preflight(core, readiness=True)
        run('systemctl', 'is-active', *UNITS, 'blackchin-signer', 'blackchin-authority', 'blackchin-dashboard-authority-review')
    except BaseException:
        if changed:
            print('Activation failed; restoring previous release pointers and draft flag. Additive migration 0030 is retained.', flush=True)
            subprocess.run(['systemctl', 'stop', *UNITS], timeout=120)
            for base, old in zip(BASES, previous):
                switch(base, old)
            for path, before in saved.items():
                if before is None:
                    path.unlink(missing_ok=True)
                else:
                    atomic_write(path, *before)
            run('systemctl', 'daemon-reload')
            run('systemctl', 'reset-failed', *UNITS)
            run('systemctl', 'start', *UNITS, timeout=120)
        raise
    print('Multi-core foundation verified. Open Network in the dashboard and the network selector in Walwel.', flush=True)
    print('Only the existing Solana runtime can execute. No keys, identities, withdrawal policies or payments were changed.', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('artifact', type=Path)
    parser.add_argument('commit')
    parser.add_argument('checksum')
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    if sys.platform != 'linux' or (args.activate and os.geteuid() != 0):
        raise SystemExit('Linux required; use sudo for --activate.')
    if shutil.disk_usage('/opt').free < 256 * 1024**2:
        raise SystemExit('At least 256 MiB free is required.')
    with ExitStack() as cleanup:
        if args.activate:
            import fcntl
            descriptor = os.open('/run/lock/blackchin-multi-core-deploy.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            cleanup.callback(os.close, descriptor)
            metadata = os.fstat(descriptor)
            if metadata.st_uid != 0 or not stat.S_ISREG(metadata.st_mode) or metadata.st_mode & 0o077:
                raise ValueError('Unsafe deployment lock file.')
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise SystemExit('Another multi-core deployment is running.')
        previous = [current_release(base) for base in BASES]
        with tempfile.TemporaryDirectory(prefix='multi-core-check-', dir='/tmp') as temporary:
            source = Path(temporary)
            verify_artifact(args.artifact, args.commit, args.checksum, source)
            verify_protected_code(source, *previous)
            for old, app in zip(previous, ['apps/wallet-web', 'apps/walwel']):
                verify_dependencies(source, old, app)
            print('Artifact, dependencies, unchanged Solana/custody code and original migrations verified.', flush=True)
            if args.activate:
                activate(source, args.commit, args.checksum, previous)
            else:
                print('Read-only checks passed. Services unchanged. Use --activate with sudo.', flush=True)


if __name__ == '__main__':
    for name in ['SIGTERM', 'SIGINT']:
        signal.signal(getattr(signal, name), lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    main()
