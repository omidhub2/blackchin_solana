#!/usr/bin/env python3
"""Create only scoped TON Mainnet Transit/AppRole identities and Agent files."""
import argparse
import getpass
import json
import os
import pwd
import stat
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

NETWORKS = ('ton-mainnet',)
ISOLATION_NETWORKS = ('bsc-mainnet', 'ethereum-mainnet')
ORIGIN = 'http://127.0.0.1:8200/v1/'


def request(path, token, body=None, missing=False):
    req = urllib.request.Request(ORIGIN + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={'X-Vault-Token': token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            data = response.read()
            return json.loads(data) if data else {}
    except urllib.error.HTTPError as error:
        if missing and error.code == 404:
            return None
        raise RuntimeError('Vault request rejected: HTTP ' + str(error.code)) from None


def policy(network):
    key = 'blackchin-' + network
    paths = [('transit/encrypt/' + key, 'update'), ('transit/decrypt/' + key, 'update'),
             ('transit/keys/' + key, 'read'), ('auth/token/lookup-self', 'read'),
             ('auth/token/renew-self', 'update'), ('auth/token/revoke-self', 'update'),
             ('sys/capabilities-self', 'update')]
    return '\n'.join('path ' + json.dumps(path) + ' { capabilities = [' + json.dumps(cap) + '] }'
                     for path, cap in paths) + '\n'


def save(path, content, uid, gid, mode=0o600):
    if path.exists() or path.is_symlink():
        raise RuntimeError('Existing private file preserved: ' + str(path))
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    with os.fdopen(fd, 'w') as stream:
        stream.write(content)
    os.chown(path, uid, gid)


def agent_files(network):
    user = network.replace('-', '_') + '_signer'
    folder = Path('/etc/blackchin-ton') / network.replace('-', '_') / 'vault'
    runtime = 'blackchin-' + network
    config = '''vault { address = "http://127.0.0.1:8200" }
auto_auth {
  method "approle" {
    mount_path = "auth/approle"
    config = {
      role_id_file_path = "ROLE"
      secret_id_file_path = "SECRET"
      remove_secret_id_file_after_reading = false
    }
  }
  sink "file" { config = { path = "SINK", mode = 0600 } }
}
'''.replace('ROLE', str(folder / 'role-id')).replace('SECRET', str(folder / 'secret-id')).replace('SINK', '/run/' + runtime + '/vault-token')
    unit = f'''[Unit]
Description=Isolated TON Vault Agent ({network})
After=network-online.target vault.service
[Service]
Type=simple
User={user}
Group={user}
ExecStart=/usr/bin/vault agent -config={folder}/agent.hcl
RuntimeDirectory={runtime}
RuntimeDirectoryMode=0700
UMask=0077
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
MemoryMax=192M
LimitCORE=0
[Install]
WantedBy=multi-user.target
'''
    return folder, user, runtime, config, unit


def bootstrap(token):
    request('auth/token/lookup-self', token)
    if 'transit/' not in request('sys/mounts', token)['data'] or 'approle/' not in request('sys/auth', token)['data']:
        raise RuntimeError('Existing Transit and AppRole mounts are required; no mount was changed.')
    # Finish all local/Vault identity conflict checks before issuing credentials.
    for network in NETWORKS:
        folder, user, runtime, config, unit = agent_files(network)
        pwd.getpwnam(user)
        if folder.exists() or folder.is_symlink() or Path('/etc/systemd/system/' + runtime + '-vault-agent.service').exists():
            raise RuntimeError('Existing TON Agent files preserved; inspect before resuming.')
        key = 'blackchin-' + network
        if request('transit/keys/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing TON Transit key preserved; inspect before resuming.')
        if request('sys/policies/acl/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing TON policy preserved; inspect before resuming.')
        if request('auth/approle/role/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing TON AppRole preserved; inspect before resuming.')
    for network in NETWORKS:
        folder, user, runtime, config, unit = agent_files(network)
        account = pwd.getpwnam(user)
        key = 'blackchin-' + network
        request('transit/keys/' + key, token, {'type': 'aes256-gcm96', 'exportable': False, 'allow_plaintext_backup': False})
        metadata = request('transit/keys/' + key, token)['data']
        if metadata['type'] != 'aes256-gcm96' or any(metadata[name] for name in ('exportable', 'allow_plaintext_backup', 'deletion_allowed')):
            raise RuntimeError('TON Transit metadata rejected.')
        request('sys/policies/acl/' + key, token, {'policy': policy(network)})
        request('auth/approle/role/' + key, token, {'token_policies': [key], 'token_no_default_policy': True,
            'token_period': '1h', 'secret_id_ttl': '0', 'secret_id_num_uses': 0, 'bind_secret_id': True})
        role_id = request('auth/approle/role/' + key + '/role-id', token)['data']['role_id']
        secret_id = request('auth/approle/role/' + key + '/secret-id', token, {})['data']['secret_id']
        folder.mkdir(mode=0o700)
        os.chown(folder, account.pw_uid, account.pw_gid)
        save(folder / 'role-id', role_id, account.pw_uid, account.pw_gid)
        save(folder / 'secret-id', secret_id, account.pw_uid, account.pw_gid)
        save(folder / 'agent.hcl', config, 0, account.pw_gid, 0o640)
        save(Path('/etc/systemd/system/' + runtime + '-vault-agent.service'), unit, 0, 0, 0o644)
        print(network + ': dedicated Transit key and restricted Agent credentials created.', flush=True)
    subprocess.run(['systemctl', 'daemon-reload'], check=True)
    verify_agent()
    print('No token printed or stored as an administrator credential. No signer/API/worker started.')


def verify_agent():
    """Verify a prepared Agent without generating any new Vault credentials."""
    for network in NETWORKS:
        folder, user, runtime, config, unit = agent_files(network)
        unit_name = runtime + '-vault-agent.service'
        runtime_directory = Path('/run') / runtime
        # Vault reads its CLI token helper configuration under HOME even when
        # AppRole supplies authentication. ProtectHome makes /home inaccessible.
        home_setting = 'HOME=' + str(runtime_directory)
        drop_in = Path('/etc/systemd/system') / (unit_name + '.d') / '40-agent-home.conf'
        drop_in.parent.mkdir(mode=0o755, exist_ok=True)
        content = '[Service]\nEnvironment=' + home_setting + '\n'
        if drop_in.is_symlink():
            raise RuntimeError('Unexpected symlink for TON Vault Agent home configuration.')
        if not drop_in.exists():
            save(drop_in, content, 0, 0, 0o644)
        elif drop_in.read_text() != content:
            raise RuntimeError('Existing TON Vault Agent home configuration differs.')
        loaded = subprocess.check_output(
            ['systemctl', 'show', unit_name, '--property=Environment', '--value'], text=True
        ).split()
        if home_setting not in loaded:
            subprocess.run(['systemctl', 'daemon-reload'], check=True, timeout=30)
            action = 'restart'
        else:
            action = 'start'
        subprocess.run(['systemctl', action, unit_name], check=True, timeout=30)
        sink = runtime_directory / 'vault-token'
        for _ in range(20):
            try:
                metadata = sink.lstat()
            except FileNotFoundError:
                time.sleep(1)
                continue
            if metadata.st_size:
                break
            time.sleep(1)
        else:
            raise RuntimeError('TON Vault Agent did not create its token file. Inspect the journal for ' + unit_name + '.')
        account = pwd.getpwnam(user)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != account.pw_uid or metadata.st_mode & 0o077:
            raise RuntimeError('TON Agent sink permissions rejected.')
        own = 'transit/decrypt/blackchin-' + network
        others = ['transit/decrypt/blackchin-evm-' + item for item in ISOLATION_NETWORKS if item != network]
        paths = [own, *others, 'transit/decrypt/blackchin-tron-mainnet', 'transit/decrypt/blackchin-envelope']
        capabilities = request('sys/capabilities-self', sink.read_text().strip(), {'paths': paths})
        if 'update' not in capabilities.get(own, []) or any(capabilities.get(path) != ['deny'] for path in paths[1:]):
            raise RuntimeError('TON Agent scope verification failed.')
        subprocess.run(['systemctl', 'is-active', '--quiet', unit_name], check=True)
        subprocess.run(['systemctl', 'enable', unit_name], check=True)
        print(network + ': Vault Agent active; dedicated key access and network isolation verified.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--prepare', action='store_true')
    mode.add_argument('--verify-existing', action='store_true')
    args = parser.parse_args()
    if args.verify_existing:
        if os.geteuid() != 0:
            raise SystemExit('Run --verify-existing with sudo.')
        try:
            verify_agent()
        except Exception as error:
            raise SystemExit('TON Vault check stopped: ' + str(error)) from None
    elif not args.prepare:
        print('Plan: one dedicated TON Mainnet Transit key, restricted AppRole and isolated Vault Agent.')
    else:
        if os.geteuid() != 0:
            raise SystemExit('Run --prepare with sudo.')
        token = getpass.getpass('Vault administrator token (hidden): ')
        try:
            bootstrap(token)
        except Exception as error:
            raise SystemExit('TON Vault setup stopped: ' + str(error)) from None
        finally:
            token = None
