#!/usr/bin/env python3
"""Create only scoped EVM testnet Transit/AppRole identities and Agent files."""
import argparse
import getpass
import json
import os
import pwd
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

NETWORKS = ('bsc-testnet', 'ethereum-sepolia')
ISOLATION_NETWORKS = ('bsc-testnet', 'ethereum-sepolia', 'bsc-mainnet', 'ethereum-mainnet')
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
    key = 'blackchin-evm-' + network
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
    user = 'evm_' + network.replace('-', '_') + '_signer'
    folder = Path('/etc/blackchin-evm') / network.replace('-', '_') / 'vault'
    runtime = 'blackchin-evm-' + network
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
Description=Isolated EVM Vault Agent ({network})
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
            raise RuntimeError('Existing EVM Agent files preserved; inspect before resuming.')
        key = 'blackchin-evm-' + network
        if request('transit/keys/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing EVM Transit key preserved; inspect before resuming.')
        if request('sys/policies/acl/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing EVM policy preserved; inspect before resuming.')
        if request('auth/approle/role/' + key, token, missing=True) is not None:
            raise RuntimeError('Existing EVM AppRole preserved; inspect before resuming.')
    for network in NETWORKS:
        folder, user, runtime, config, unit = agent_files(network)
        account = pwd.getpwnam(user)
        key = 'blackchin-evm-' + network
        request('transit/keys/' + key, token, {'type': 'aes256-gcm96', 'exportable': False, 'allow_plaintext_backup': False})
        metadata = request('transit/keys/' + key, token)['data']
        if metadata['type'] != 'aes256-gcm96' or any(metadata[name] for name in ('exportable', 'allow_plaintext_backup', 'deletion_allowed')):
            raise RuntimeError('EVM Transit metadata rejected.')
        request('sys/policies/acl/' + key, token, {'policy': policy(network)})
        request('auth/approle/role/' + key, token, {'token_policies': [key], 'token_no_default_policy': True,
            'token_period': '1h', 'secret_id_ttl': '720h', 'secret_id_num_uses': 0, 'bind_secret_id': True})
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
    for network in NETWORKS:
        folder, user, runtime, config, unit = agent_files(network)
        subprocess.run(['systemctl', 'enable', '--now', runtime + '-vault-agent.service'], check=True)
        sink = Path('/run') / runtime / 'vault-token'
        for _ in range(20):
            if sink.is_file() and sink.stat().st_size:
                break
            time.sleep(1)
        else:
            raise RuntimeError('New EVM Vault Agent did not become ready.')
        account = pwd.getpwnam(user)
        if sink.stat().st_uid != account.pw_uid or sink.stat().st_mode & 0o077:
            raise RuntimeError('EVM Agent sink permissions rejected.')
        own = 'transit/decrypt/blackchin-evm-' + network
        others = ['transit/decrypt/blackchin-evm-' + item for item in ISOLATION_NETWORKS if item != network]
        paths = [own, *others, 'transit/decrypt/blackchin-envelope']
        capabilities = request('sys/capabilities-self', sink.read_text().strip(), {'paths': paths})
        if 'update' not in capabilities.get(own, []) or any(capabilities.get(path) != ['deny'] for path in paths[1:]):
            raise RuntimeError('EVM Agent scope verification failed.')
        print(network + ': Agent ready; own key allowed, Solana and other EVM key denied.', flush=True)
    print('No token printed or stored as an administrator credential. No signer/API/worker started.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    if not args.prepare:
        print('Plan: two fresh EVM testnet Transit keys, AppRoles and isolated Vault Agents only.')
    else:
        if os.geteuid() != 0:
            raise SystemExit('Run --prepare with sudo.')
        token = getpass.getpass('Vault administrator token (hidden): ')
        try:
            bootstrap(token)
        except Exception as error:
            raise SystemExit('EVM Vault setup stopped: ' + str(error)) from None
        finally:
            token = None
