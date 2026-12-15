"""Controlled core/dashboard integration. EVM execution stays disabled."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import runpy
import shutil
import subprocess
import tempfile
import time
import urllib.request
from multi_core_release import current_release, extract_artifact, tree_hashes, verify_dependencies

COMMIT = '2dcfcedfa03ab53678626e6418788f0351321cba'
CHECKSUM = '6b9ded325d6cfd05c8f7b2f489415230e46e0004454a3bb4e2d3cc64a31ea231'
ARTIFACT = Path('/home/blackchin/walwel-build/dist/evm-dashboard-' + COMMIT + '.tar.gz')
BASE = Path('/opt/blackchin-production')
EVM = Path('/opt/blackchin-evm/current')
UNITS = ['blackchin-api', 'blackchin-web', 'blackchin-dashboard-authority-review']
NETWORKS = ('bsc_testnet', 'ethereum_sepolia')
SITE = Path('/etc/nginx/sites-available/blackchin-ip.conf')


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def write(path, data, mode=0o644, uid=0, gid=0):
    if path.is_symlink():
        raise RuntimeError('Configuration symlink refused.')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.evm-' + str(os.getpid()))
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    os.chown(temporary, uid, gid)
    temporary.replace(path)


def switch(target):
    link = BASE / ('current.evm-' + str(os.getpid()))
    link.symlink_to(target)
    link.replace(BASE / 'current')


def ready(url):
    for _ in range(60):
        try:
            with urllib.request.urlopen(url, timeout=4) as response:
                if response.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('Readiness check failed.')


def stage(source, previous):
    target = BASE / 'releases' / COMMIT
    if target.exists() or target.is_symlink():
        raise RuntimeError('Existing target release preserved; inspect before retrying.')
    with tempfile.TemporaryDirectory(prefix='.evm-stage-', dir=BASE / 'releases') as temporary:
        staged = Path(temporary) / 'release'
        def ignore(path, names):
            return ['.next'] if Path(path) == previous / 'apps/wallet-web' else ['__pycache__']
        shutil.copytree(previous, staged, copy_function=os.link, symlinks=True, ignore=ignore)
        for item in sorted(source.rglob('*')):
            destination = staged / item.relative_to(source)
            if item.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
                destination.chmod(0o755)
            else:
                temporary_file = destination.with_name(destination.name + '.evm-replace')
                shutil.copyfile(item, temporary_file)
                temporary_file.chmod(0o755 if item.stat().st_mode & 0o111 else 0o644)
                temporary_file.replace(destination)
        (staged / 'services/evm/node_modules').symlink_to(EVM / 'services/evm/node_modules', target_is_directory=True)
        (staged / 'MULTI_CORE_ARTIFACT_SHA256').unlink(missing_ok=True)
        (staged / 'EVM_DASHBOARD_ARTIFACT_SHA256').write_text(CHECKSUM + '\n')
        cache = staged / 'apps/wallet-web/.next/cache'
        cache.mkdir(parents=True, exist_ok=True)
        user = pwd.getpwnam('blackchin-web')
        os.chown(cache, user.pw_uid, user.pw_gid)
        cache.chmod(0o750)
        staged.chmod(0o755)
        staged.rename(target)
    return target


def probe_authority(network):
    code = "import{readFileSync}from'node:fs';import{privateClient}from'" + str(EVM / 'services/evm/transport.mjs') + "';const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE));const f=privateClient({networkId:c.networkId,key:readFileSync(c.authorityKeyFile,'utf8').trim(),audience:'authority',url:c.authorityUrl});try{const r=await f('/health');if(r.ready!==true)process.exit(1);}catch{process.exit(1);}"
    for _ in range(15):
        result = subprocess.run(['runuser', '-u', 'evm_' + network + '_worker', '--', 'env', 'EVM_CONFIG_FILE=/etc/blackchin-evm/' + network + '/worker.json', '/usr/bin/node', '--input-type=module', '-e', code], cwd='/', capture_output=True)
        if result.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError('Authenticated EVM Authority probe failed.')


def probe_api(target, network):
    code = "import{evmBridge}from'" + str(target / 'src/infrastructure/security/evm-bridge.js') + "';try{const r=await evmBridge('" + network.replace('_', '-') + "',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{});if(r.ready!==true||r.executionReady!==false)process.exit(1);}catch{process.exit(1);}"
    for _ in range(15):
        result = subprocess.run(['runuser', '-u', 'blackchin', '--', 'env', 'EVM_BRIDGE_CONFIG_FILE=/etc/blackchin-production/evm-bridge.json', '/usr/bin/node', '--input-type=module', '-e', code], cwd='/', capture_output=True)
        if result.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError('Authenticated disabled-execution EVM API probe failed.')


def activate(source, previous):
    for service in [*UNITS, 'blackchin-signer', 'blackchin-authority', 'walwel-api', 'walwel-web']:
        run('systemctl', 'is-active', '--quiet', service)
    for network in NETWORKS:
        config = json.loads((Path('/etc/blackchin-evm') / network / 'api.json').read_text())
        if config['networkId'] != network.replace('_', '-') or config['executionEnabled'] is not False:
            raise RuntimeError('Only execution-disabled testnet configuration is permitted.')
    drops = {
        Path('/etc/systemd/system/blackchin-api.service.d/94-evm.conf'): b'[Service]\nEnvironment=EVM_BRIDGE_CONFIG_FILE=/etc/blackchin-production/evm-bridge.json\n',
        Path('/etc/systemd/system/blackchin-dashboard-authority-review.service.d/94-evm.conf'): b'[Service]\nEnvironment=EVM_REVIEW_CONFIG_FILE=/etc/blackchin-evm/review.json\n',
    }
    unit = Path('/etc/systemd/system/blackchin-evm-api@.service')
    review_copy = Path('/etc/blackchin-evm/review.json')
    if any(path.exists() or path.is_symlink() for path in [*drops, unit, review_copy]):
        raise RuntimeError('Existing EVM integration configuration preserved.')
    nginx = SITE.read_bytes()
    needle = b'    location ^~ /api/v1/ {'
    if nginx.count(needle) != 1 or b'/api/v1/dashboard/evm-review/' in nginx:
        raise RuntimeError('Unexpected nginx routing; preserved.')
    snippet = (source / 'infra/evm/nginx-locations.conf.example').read_bytes() + b'\n'
    target = stage(source, previous)
    preflight = runpy.run_path(str(Path(__file__).with_name('deploy-multi-core.py')))['preflight']
    preflight(target)
    run('nginx', '-t')
    backup = Path('/var/backups/blackchin') / ('evm-dashboard-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
    backup.mkdir(mode=0o700, parents=True)
    write(backup / 'previous-release', (str(previous) + '\n').encode(), 0o600)
    write(backup / 'nginx-site', nginx, 0o600)
    changed = False
    new_units = ['blackchin-evm-api@' + network + '.service' for network in NETWORKS]
    try:
        changed = True
        group = pwd.getpwnam('blackchin-authority-review').pw_gid
        write(review_copy, Path('/etc/blackchin-production/evm-review.json').read_bytes(), 0o640, gid=group)
        for path, data in drops.items():
            write(path, data)
        write(unit, (source / 'infra/evm/blackchin-evm-api@.service').read_bytes())
        write(SITE, nginx.replace(needle, snippet + needle))
        run('nginx', '-t')
        run('systemctl', 'daemon-reload')
        run('systemctl', 'stop', *UNITS, timeout=120)
        switch(target)
        run('systemctl', 'reset-failed', *UNITS)
        run('systemctl', 'start', 'blackchin-dashboard-authority-review', timeout=60)
        for network in NETWORKS:
            probe_authority(network)
        run('systemctl', 'start', 'blackchin-api', 'blackchin-web', *new_units, timeout=90)
        for network in NETWORKS:
            probe_api(target, network)
        ready('http://127.0.0.1:3000/health/ready')
        ready('http://127.0.0.1:3001/login')
        run('systemctl', 'reload', 'nginx')
        ready('https://91.239.211.189/login')
        preflight(target, readiness=True)
        run('systemctl', 'is-active', *UNITS, *new_units, 'blackchin-signer', 'blackchin-authority', 'walwel-api', 'walwel-web')
        run('systemctl', 'enable', *new_units)
    except BaseException:
        if changed:
            print('Integration failed; restoring previous release, nginx and service configuration.', flush=True)
            subprocess.run(['systemctl', 'stop', *UNITS, *new_units], timeout=120)
            subprocess.run(['systemctl', 'disable', *new_units])
            switch(previous)
            write(SITE, nginx)
            for path in [*drops, unit, review_copy]:
                path.unlink(missing_ok=True)
            run('systemctl', 'daemon-reload')
            run('systemctl', 'reset-failed', *UNITS)
            run('systemctl', 'start', *UNITS, timeout=120)
            run('nginx', '-t')
            run('systemctl', 'reload', 'nginx')
        raise
    print('Core/dashboard and two EVM Authorities integrated. API execution remains disabled; no EVM worker or payment started.', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    if args.activate and os.geteuid() != 0:
        raise SystemExit('Use sudo for --activate.')
    if args.activate:
        import fcntl
        descriptor = os.open('/run/lock/blackchin-evm-dashboard-deploy.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        if os.fstat(descriptor).st_uid != 0 or os.fstat(descriptor).st_mode & 0o077:
            raise RuntimeError('Unsafe deployment lock file.')
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if shutil.disk_usage('/opt').free < 256 * 1024**2:
        raise SystemExit('At least 256 MiB free is required.')
    previous = current_release(BASE)
    with tempfile.TemporaryDirectory(prefix='evm-dashboard-check-', dir='/tmp') as temporary:
        source = Path(temporary) / 'source'
        source.mkdir(mode=0o755)
        with tempfile.TemporaryFile(dir=temporary) as snapshot:
            with ARTIFACT.open('rb') as original:
                shutil.copyfileobj(original, snapshot)
            snapshot.seek(0)
            if hashlib.file_digest(snapshot, 'sha256').hexdigest() != CHECKSUM:
                raise RuntimeError('Dashboard artifact checksum mismatch.')
            snapshot.seek(0)
            extract_artifact(snapshot, source)
        if (source / 'DEPLOYED_COMMIT').read_text().strip() != COMMIT or not (source / 'apps/wallet-web/.next/BUILD_ID').is_file():
            raise RuntimeError('Compiled dashboard artifact identity mismatch.')
        allowed = runpy.run_path(str(Path(__file__).with_name('build-evm-dashboard-release.py')))['ALLOWED']
        for directory in ('src', 'Solana', 'PostgreSQL', 'config', 'nitro', 'migrations'):
            old, new = tree_hashes(previous, directory), tree_hashes(source, directory)
            if {path for path in old.keys() | new.keys() if old.get(path) != new.get(path)} - allowed:
                raise RuntimeError('Unexpected protected Solana/custody/migration changes.')
        verify_dependencies(source, previous, 'apps/wallet-web')
        if (source / 'services/evm/package-lock.json').read_bytes() != (EVM / 'services/evm/package-lock.json').read_bytes():
            raise RuntimeError('EVM dependency lock mismatch.')
        print('Artifact, Linux dashboard build, unchanged Solana/custody/migrations and dependency locks verified.', flush=True)
        if args.activate:
            activate(source, previous)
        else:
            print('Read-only checks passed. Use sudo with --activate for controlled deployment.')


if __name__ == '__main__':
    main()
