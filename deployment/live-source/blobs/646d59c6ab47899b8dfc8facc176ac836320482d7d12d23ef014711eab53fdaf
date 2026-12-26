#!/usr/bin/env python3
"""Prepare private EVM configs and start only the two isolated signers."""
import argparse
import json
import os
import pwd
import secrets
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

COMMIT = 'a9883e58ef818b53d7c7d6ccc3358d208c9d4242'
RELEASE = Path('/opt/blackchin-evm/releases') / COMMIT
BASE = Path('/etc/blackchin-evm')
CORE = Path('/etc/blackchin-production')
NETWORKS = {
    'bsc-testnet': ('https://bsc-prebsc-dataseed.bnbchain.org', '97', '0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34', 3200),
    'ethereum-sepolia': ('https://ethereum-sepolia-rpc.publicnode.com', '11155111', '0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9', 3210),
}


def run(*args, **kwargs):
    return subprocess.run(args, check=True, cwd='/', **kwargs)


def rpc(url, method, params=None):
    body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or []}).encode()
    req = urllib.request.Request(url, data=body, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            data = json.load(response)
        if data.get('error') or data.get('id') != 1:
            raise ValueError()
        return data['result']
    except Exception:
        raise RuntimeError('Testnet RPC preflight failed: ' + method) from None


def directory(path, group):
    path.mkdir(mode=0o750)
    os.chown(path, 0, pwd.getpwnam(group).pw_gid)


def save(path, value, group):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o640)
    with os.fdopen(fd, 'w') as stream:
        stream.write(value)
    os.chown(path, 0, pwd.getpwnam(group).pw_gid)


def configure():
    if os.geteuid() != 0:
        raise SystemExit('Run --prepare with sudo. No administrator token is required.')
    if (RELEASE / 'DEPLOYED_COMMIT').read_text().strip() != COMMIT:
        raise RuntimeError('Installed release mismatch.')
    current = RELEASE.parent.parent / 'current'
    if current.exists() or current.is_symlink():
        raise RuntimeError('Existing EVM current link preserved; inspect before configuring.')
    global_paths = [CORE / 'evm', CORE / 'evm-bridge.json', CORE / 'evm-review.json', Path('/etc/systemd/system/blackchin-evm-signer@.service')]
    for path in global_paths:
        if path.exists() or path.is_symlink():
            raise RuntimeError('Existing EVM configuration preserved: ' + str(path))
    starts = {}
    for network, (url, chain, genesis, port) in NETWORKS.items():
        suffix = network.replace('-', '_')
        folder = BASE / suffix
        for path in [folder / name for name in ('api', 'worker', 'signer', 'review', 'api.json', 'worker.json', 'signer.json')]:
            if path.exists() or path.is_symlink():
                raise RuntimeError('Existing private runtime configuration preserved.')
        for kind in ('api', 'worker', 'signer'):
            pwd.getpwnam('evm_' + suffix + '_' + kind)
        run('systemctl', 'is-active', '--quiet', 'blackchin-evm-' + network + '-vault-agent.service')
        for number in (port, port + 2, port + 3):
            with socket.socket() as check:
                check.bind(('127.0.0.1', number))
        if int(rpc(url, 'eth_chainId'), 16) != int(chain) or rpc(url, 'eth_getBlockByNumber', ['0x0', False])['hash'] != genesis:
            raise RuntimeError('Testnet RPC identity mismatch.')
        head = int(rpc(url, 'eth_blockNumber'), 16)
        start = max(0, head - 20)
        if network == 'ethereum-sepolia':
            start = min(start, int(rpc(url, 'eth_getBlockByNumber', ['finalized', False])['number'], 16))
        rpc(url, 'eth_getLogs', [{'fromBlock': hex(start), 'toBlock': hex(start), 'topics': ['0x' + '0' * 64]}])
        starts[network] = str(start)
    pwd.getpwnam('blackchin-authority-review')
    directory(CORE / 'evm', 'blackchin')
    bridge, reviews = [], []
    for network, (url, chain, genesis, port) in NETWORKS.items():
        suffix = network.replace('-', '_')
        folder = BASE / suffix
        users = {kind: 'evm_' + suffix + '_' + kind for kind in ('api', 'worker', 'signer')}
        for kind, user in users.items():
            directory(folder / kind, user)
        directory(folder / 'review', 'blackchin-authority-review')
        directory(CORE / 'evm' / network, 'blackchin')
        key_values = {name: secrets.token_hex(32) + '\n' for name in ('bridge', 'authorization', 'signer', 'authority', 'webhook')}
        copies = {
            'bridge': [(folder / 'api/bridge.key', users['api']), (CORE / 'evm' / network / 'bridge.key', 'blackchin')],
            'authorization': [(folder / 'worker/authorization.key', users['worker']), (CORE / 'evm' / network / 'authorization.key', 'blackchin')],
            'signer': [(folder / 'signer/transport.key', users['signer']), (folder / 'worker/signer.key', users['worker'])],
            'authority': [(folder / 'review/transport.key', 'blackchin-authority-review'), (folder / 'worker/authority.key', users['worker'])],
            'webhook': [(folder / 'api/webhook.key', users['api']), (folder / 'worker/webhook.key', users['worker'])],
        }
        for name, targets in copies.items():
            for path, group in targets:
                save(path, key_values[name], group)
        private = run('openssl', 'genpkey', '-algorithm', 'ED25519', capture_output=True).stdout
        public = run('openssl', 'pkey', '-pubout', input=private, capture_output=True).stdout
        save(folder / 'review/authority-private.pem', private.decode(), 'blackchin-authority-review')
        save(folder / 'signer/authority-public.pem', public.decode(), users['signer'])
        for kind in ('api', 'worker', 'signer'):
            template = (RELEASE / 'infra/evm' / (kind + '.json.example')).read_text().replace('bsc-testnet', network).replace('bsc_testnet', suffix)
            config = json.loads(template)
            config.update(networkId=network, port=port + {'api': 0, 'worker': 1, 'signer': 2}[kind], scannerStartHeight=starts[network], nativeTraceMode='direct-only')
            if kind != 'signer':
                config.update(rpcUrl=url, genesisHash=genesis, confirmations=20)
            if kind == 'api':
                config['executionEnabled'] = False
            if kind == 'worker':
                config.update(signerUrl=f'http://127.0.0.1:{port + 2}/', authorityUrl=f'http://127.0.0.1:{port + 3}/')
            save(folder / (kind + '.json'), json.dumps(config, indent=2) + '\n', users[kind])
        review = json.loads((RELEASE / 'infra/evm/review.json.example').read_text().replace('bsc-testnet', network).replace('bsc_testnet', suffix))['networks'][0]
        review.update(port=port + 3, rpcUrl=url, genesisHash=genesis, confirmations=20)
        reviews.append(review)
        bridge.append({'networkId': network, 'url': f'http://127.0.0.1:{port}/', 'keyFile': str(CORE / 'evm' / network / 'bridge.key'), 'authorizationKeyFile': str(CORE / 'evm' / network / 'authorization.key')})
        print(network + ': private keys and disabled-execution configuration created.', flush=True)
    save(CORE / 'evm-bridge.json', json.dumps({'networks': bridge}, indent=2) + '\n', 'blackchin')
    save(CORE / 'evm-review.json', json.dumps({'networks': reviews}, indent=2) + '\n', 'blackchin-authority-review')
    current.symlink_to(RELEASE)
    unit_path = Path('/etc/systemd/system/blackchin-evm-signer@.service')
    if unit_path.exists():
        raise RuntimeError('Existing signer unit preserved; inspect before starting.')
    unit_path.write_text((RELEASE / 'infra/evm/blackchin-evm-signer@.service').read_text())
    unit_path.chmod(0o644)
    run('systemctl', 'daemon-reload')
    for network in NETWORKS:
        suffix = network.replace('-', '_')
        service = 'blackchin-evm-signer@' + suffix + '.service'
        run('systemctl', 'enable', '--now', service)
        probe = "import {readFileSync} from 'node:fs'; import {privateClient} from '" + str(RELEASE / 'services/evm/transport.mjs') + "'; const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE)); const call=privateClient({networkId:c.networkId,key:readFileSync(c.signerKeyFile,'utf8').trim(),audience:'signer',url:c.signerUrl}); try {const r=await call('/health');if(r.ready!==true||r.networkId!==c.networkId)process.exit(1);}catch{process.exit(1);}"
        for _ in range(15):
            result = subprocess.run(['runuser', '-u', 'evm_' + suffix + '_worker', '--', 'env', 'EVM_CONFIG_FILE=' + str(BASE / suffix / 'worker.json'), '/usr/bin/node', '--input-type=module', '-e', probe], cwd='/', capture_output=True)
            if result.returncode == 0:
                print(network + ': signer authenticated health verified.', flush=True)
                break
            time.sleep(1)
        else:
            raise RuntimeError('Signer probe failed; private files preserved for inspection.')
    print('Only EVM signers started. API/worker execution remains disabled; corporate services unchanged.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    if args.prepare:
        try:
            configure()
        except Exception as error:
            raise SystemExit('EVM configuration stopped: ' + str(error)) from None
    else:
        print('Plan: private EVM testnet runtime keys/configs; start isolated signers only. No Vault admin token needed.')
