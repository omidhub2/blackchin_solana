"""Existing-host activation. Reuses dashboard credentials; never sends funds."""
import argparse
from migration_credentials import load_migrator_url
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import time
import urllib.error
import urllib.request

BASE = Path('/opt/blackchin-production')
BACKUP = Path('/var/backups/blackchin/unified-dashboard-identity')
NGINX = Path('/etc/nginx/sites-available/blackchin-ip.conf')
SNIPPET = Path('/etc/nginx/snippets/blackchin-unified-review.conf')
REVIEW_UNIT = Path('/etc/systemd/system/blackchin-dashboard-authority-review.service')
API_DROPIN = Path('/etc/systemd/system/blackchin-api.service.d/90-unified-dashboard.conf')
AUTH_DROPIN = Path('/etc/systemd/system/blackchin-authority.service.d/90-unified-dashboard.conf')
UNITS = ['blackchin-api', 'blackchin-web', 'blackchin-authority', 'blackchin-signer', 'blackchin-dashboard-authority-review']

def command(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)

def stop_wallet_services():
    units = []
    for unit in [*UNITS, 'blackchin-authority-review']:
        state = subprocess.run(['systemctl', 'show', unit, '-p', 'LoadState', '--value'], capture_output=True, text=True).stdout.strip()
        if state == 'loaded':
            units.append(unit)
    if units:
        command(['systemctl', 'stop', *units])

def integrate_nginx(text):
    marker = '    listen 443 ssl;'
    if text.count(marker) != 1 or 'blackchin-unified-review.conf' in text:
        raise ValueError('Inspect the existing HTTPS configuration before activation')
    return text.replace(marker, marker + '\n    include /etc/nginx/snippets/blackchin-unified-review.conf;', 1)

def private_write(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, 'w') as stream:
        stream.write(text)
        stream.flush()
        os.fsync(stream.fileno())

def switch_release(target):
    pending = BASE / ('current.unified.' + str(os.getpid()))
    pending.symlink_to(target)
    pending.replace(BASE / 'current')

def status(url):
    try:
        with urllib.request.urlopen(url, timeout=8) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, TimeoutError):
        return 0

def wait_for(url, expected, attempts=30):
    for _ in range(attempts):
        if status(url) == expected:
            return
        time.sleep(2)
    raise RuntimeError('Readiness failed: ' + url)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--activate', action='store_true')
    parser.add_argument('--resume', action='store_true')
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo from the verified production release.')
    release = Path(__file__).resolve().parent.parent
    if release.parent != BASE / 'releases' or release.stat().st_uid != 0 or release.stat().st_mode & 0o022:
        raise SystemExit('A restricted root-owned release is required.')
    if (release / 'DEPLOYED_COMMIT').read_text().strip() != release.name:
        raise SystemExit('Release identity does not match its directory.')
    previous = (BASE / 'current').resolve(strict=True)
    nginx_before = NGINX.read_text()
    nginx_after = integrate_nginx(nginx_before)
    for path in [*([] if args.resume else [BACKUP]), REVIEW_UNIT, API_DROPIN, AUTH_DROPIN, SNIPPET, Path('/etc/blackchin-production/unified-review.env')]:
        if path.exists():
            raise SystemExit('Existing rollout state: inspect before continuing: ' + str(path))
    if args.resume:
        if (BACKUP / 'previous-release').read_text().strip() != str(previous) or (BACKUP / 'nginx.conf').read_text() != nginx_before:
            raise SystemExit('Resume requires the restored original release and HTTPS configuration.')
        meta=(BACKUP / 'credentials.json').stat()
        if meta.st_uid != 0 or meta.st_mode & 0o077:
            raise SystemExit('Restricted original credential backup required.')
    for path in ['/etc/blackchin-authority-review/database.json', '/etc/blackchin-authority/public-registry.json']:
        if not Path(path).is_file():
            raise SystemExit('Required local security configuration missing: ' + path)
    cache = release / 'apps/wallet-web/.next/cache'
    cache.mkdir(parents=True, exist_ok=True)
    web = pwd.getpwnam('blackchin-web')
    os.chown(cache, web.pw_uid, web.pw_gid)
    os.chmod(cache, 0o750)
    command(['runuser', '-u', 'blackchin', '--', 'test', '-r', str(release / 'src/index.js')])
    command(['runuser', '-u', 'blackchin-authority-review', '--', 'test', '-r', str(release / 'scripts/dashboard-authority-review-server.mjs')])
    print('Release, cache, service identities and existing HTTPS route verified.', flush=True)
    if not args.activate:
        print('Check completed. Services unchanged. Use --activate for controlled maintenance.')
        return
    email = input('Existing second dashboard administrator email: ').strip().lower()
    migrator = load_migrator_url()
    environment = os.environ.copy()
    environment['REVIEW_SETUP_MIGRATOR_URL'] = migrator
    environment['REVIEW_SETUP_SECOND_EMAIL'] = email
    resume_flags=['--resume'] if args.resume else []
    command(['/usr/bin/node', str(release / 'scripts/configure-unified-review.mjs'), '--check-only', *resume_flags], cwd=release, env=environment)
    if not args.resume:
        BACKUP.mkdir(mode=0o700)
        private_write(BACKUP / 'nginx.conf', nginx_before)
        private_write(BACKUP / 'previous-release', str(previous) + '\n')
    print('Stopping wallet services for identity handoff. Vault remains running.', flush=True)
    installed = []
    switched = False
    try:
        stop_wallet_services()
        # The local review/collection schemas were already prepared on this host.
        # This resolver refuses recovery if any durable signer intent exists.
        command(['/usr/bin/node', '--env-file=/etc/blackchin-production/api.env',
                 str(release / 'scripts/resolve-unsigned-withdrawal.mjs'),
                 '1', 'withdrawal-20261209-001', 'RESOLVE-UNSIGNED'], cwd=release)
        command(['/usr/bin/node', str(release / 'scripts/configure-unified-review.mjs'), *resume_flags], cwd=release, env=environment)
        shutil.copyfile(release / 'infra/nginx/dashboard-authority-review-location.conf', SNIPPET)
        os.chmod(SNIPPET, 0o644)
        installed.append(SNIPPET)
        shutil.copyfile(release / 'infra/systemd/blackchin-dashboard-authority-review.service', REVIEW_UNIT)
        os.chmod(REVIEW_UNIT, 0o644)
        installed.append(REVIEW_UNIT)
        private_write(API_DROPIN, '[Unit]\nAfter=blackchin-dashboard-authority-review.service\nWants=blackchin-dashboard-authority-review.service\n[Service]\nEnvironmentFile=/etc/blackchin-production/unified-review.env\n', 0o644)
        installed.append(API_DROPIN)
        private_write(AUTH_DROPIN, '[Service]\nWorkingDirectory=/opt/blackchin-production/current\nExecStart=\nExecStart=/usr/bin/node /opt/blackchin-production/current/scripts/authority-server.mjs\nEnvironment=AUTHORITY_REVIEW_ENABLED=true\nEnvironment=AUTHORITY_WALLET_REGISTRY_CONFIG_FILE=/etc/blackchin-authority/public-registry.json\n', 0o644)
        installed.append(AUTH_DROPIN)
        NGINX.write_text(nginx_after)
        command(['nginx', '-t'])
        switch_release(release)
        switched = True
        command(['systemctl', 'daemon-reload'])
        command(['systemctl', 'reset-failed', *UNITS])
        command(['systemctl', 'start', 'blackchin-dashboard-authority-review'])
        wait_for('http://127.0.0.1:3002/api/v1/dashboard/auth/session', 401)
        command(['systemctl', 'start', 'blackchin-signer', 'blackchin-authority'])
        command(['systemctl', 'start', 'blackchin-api', 'blackchin-web'])
        wait_for('http://127.0.0.1:3000/health/ready', 200, 60)
        wait_for('http://127.0.0.1:3001/login', 200)
        command(['runuser', '-u', 'blackchin', '--', '/usr/bin/node',
                 '--env-file=/etc/blackchin-production/api.env', '--env-file=/etc/blackchin-production/api-remote.env',
                 '--env-file=/etc/blackchin-production/unified-review.env',
                 str(release / 'scripts/mainnet-preflight.mjs'), '--readiness'], cwd=release)
        command(['systemctl', 'reload', 'nginx'])
        wait_for('https://91.239.211.189/login', 200)
        wait_for('https://91.239.211.189/api/v1/dashboard/auth/session', 401)
        # The private session bridge must never be reachable through public routing.
        if status('https://91.239.211.189/internal/health') != 404:
            raise RuntimeError('Private identity endpoint is publicly routed')
        command(['systemctl', 'enable', 'blackchin-dashboard-authority-review'])
        print('Unified core deployment verified. Sign in with the SAME dashboard password and Authenticator. No funds sent.')
    except BaseException:
        print('Activation failed. Stopping new services and restoring the previous release.', flush=True)
        stop_wallet_services()
        credential_backup = BACKUP / 'credentials.json'
        if credential_backup.exists():
            command(['/usr/bin/node', str(release / 'scripts/restore-dashboard-identities.mjs')], env=environment, cwd=release)
        NGINX.write_text(nginx_before)
        for path in reversed(installed):
            path.unlink()
        if switched:
            switch_release(previous)
        command(['systemctl', 'daemon-reload'])
        command(['nginx', '-t'])
        command(['systemctl', 'reload', 'nginx'])
        command(['systemctl', 'reset-failed', 'blackchin-api', 'blackchin-web'])
        command(['systemctl', 'start', 'blackchin-signer', 'blackchin-authority', 'blackchin-api', 'blackchin-web'])
        raise
    finally:
        environment.pop('REVIEW_SETUP_MIGRATOR_URL', None)
        migrator = None

if __name__ == '__main__':
    main()
