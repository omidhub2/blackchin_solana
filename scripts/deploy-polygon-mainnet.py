#!/usr/bin/env python3
"""Prepare Polygon's independent identities, then activate the shared dashboard."""
import argparse
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import socket
import subprocess

HERE = Path(__file__).resolve().parent
NETWORK = 'polygon-mainnet'
GENESIS = '0xa9c28ce2141b56c474f1dc504bee9b01eb1bd7d1a507580d5519d4437a97de1b'
RPC = 'https://polygon.gateway.tenderly.co'
BASE = Path('/etc/blackchin-evm/polygon_mainnet')
STATE = Path('/etc/blackchin-evm/polygon-mainnet-preparation.json')


def load(name):
    return runpy.run_path(str(HERE / name))


def stage(state, phase):
    state['phase'] = phase
    temp = STATE.with_name(STATE.name + '.next-' + str(os.getpid()))
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temp.replace(STATE)


def main(args):
    if not args.activate:
        print('Plan: Polygon PoS Mainnet, chain 137, POL + 20 ERC20 contracts, isolated custody/databases and the shared dashboard. No wallet or payment.')
        return
    if os.geteuid() != 0:
        raise RuntimeError('Run --activate with sudo. Enter the Vault token only at the hidden terminal prompt.')
    if not re.fullmatch('[a-f0-9]{40}', args.commit) or any(not re.fullmatch('[a-f0-9]{64}', value) for value in (args.runtime_sha, args.ui_sha)):
        raise RuntimeError('Exact commit and artifact checksums required.')
    lock = os.open('/run/lock/blackchin-polygon-preparation.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    if os.fstat(lock).st_uid != 0 or os.fstat(lock).st_mode & 0o077:
        raise RuntimeError('Unsafe preparation lock.')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    identity = {'commit': args.commit, 'runtimeSha': args.runtime_sha, 'uiSha': args.ui_sha}
    activation = load('activate-polygon-mainnet.py')
    helpers = load('activate-bsc-mainnet-receive.py')
    artifacts = [HERE.parent / 'dist' / (prefix + args.commit + '.tar.gz') for prefix in ('blackchin-evm-', 'dashboard-ui-')]
    for artifact, expected in zip(artifacts, (args.runtime_sha, args.ui_sha)):
        with artifact.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise RuntimeError('Artifact checksum mismatch. No credentials changed.')
    if STATE.exists() or STATE.is_symlink():
        metadata = STATE.lstat()
        if STATE.is_symlink() or metadata.st_uid != 0 or metadata.st_mode & 0o077:
            raise RuntimeError('Unsafe preparation state.')
        state = json.loads(STATE.read_text())
        if any(state.get(key) != value for key, value in identity.items()):
            raise RuntimeError('Existing preparation belongs to another reviewed artifact. Keys preserved.')
    else:
        if BASE.exists() or BASE.is_symlink():
            raise RuntimeError('Existing Polygon configuration preserved; inspect before provisioning.')
        state = {**identity, 'phase': 'new'}
    if (BASE / 'activated.json').exists():
        raise RuntimeError('Polygon already activated. This command never reprovisions or replaces an active network.')
    if getattr(args, 'resume_only', False) and state.get('phase') != 'signer':
        raise RuntimeError('Resume requires completed signer preparation; no provisioning is allowed.')
    # Verify live public source before creating keys or stopping any service.
    for unit, names in ((activation['PRIVATE'], tuple('services/evm/' + name for name in activation['FILES'])),
                        (activation['CORE'], activation['CORE_FILES'])):
        activation['check_previous'](activation['cwd'](unit), names)
    runtime = Path('/opt/blackchin-evm/releases') / args.commit
    if not runtime.exists():
        if getattr(args, 'resume_only', False):
            raise RuntimeError('Prepared runtime missing. Resume never installs or reprovisions custody.')
        runtime = helpers['install'](artifacts[0], args.commit, args.runtime_sha)
    elif runtime.is_symlink() or runtime.stat().st_uid != 0 or runtime.stat().st_mode & 0o022 or (runtime / 'DEPLOYED_COMMIT').read_text().strip() != args.commit:
        raise RuntimeError('Unexpected installed runtime.')
    if state['phase'] == 'new':
        for port in (3240, 3242, 3243):
            with socket.socket() as check:
                check.bind(('127.0.0.1', port))
        rpc = load('evm-runtime-helpers.py')['rpc']
        if int(rpc(RPC, 'eth_chainId'), 16) != 137 or rpc(RPC, 'eth_getBlockByNumber', ['0x0', False])['hash'] != GENESIS:
            raise RuntimeError('Polygon Mainnet RPC identity mismatch.')
        if not rpc(RPC, 'eth_getBlockByNumber', ['finalized', False]):
            raise RuntimeError('Polygon finalized blocks unavailable.')
        stage(state, 'new')
    token = None
    try:
        if state['phase'] in ('new', 'databases'):
            token = getpass.getpass('Vault administrator token (hidden; Polygon identity only): ').strip()
            if not token:
                raise RuntimeError('Vault token required.')
            load('bootstrap-evm-mainnet-vault.py')['request']('auth/token/lookup-self', token)
        if state['phase'] == 'new':
            prepare = load('prepare-evm-mainnet-host.py')['prepare']
            prepare.__globals__.update(NETWORKS={NETWORK: GENESIS}, RELEASE=runtime, COMMIT=args.commit)
            prepare()
            stage(state, 'databases')
        if state['phase'] == 'databases':
            bootstrap = load('bootstrap-evm-mainnet-vault.py')['bootstrap']
            bootstrap.__globals__.update(NETWORKS=(NETWORK,), ISOLATION_NETWORKS=('polygon-mainnet', 'ethereum-mainnet', 'bsc-mainnet'))
            bootstrap(token)
            stage(state, 'vault')
        if state['phase'] == 'vault':
            prepare = load('configure-bsc-mainnet-signer.py')['prepare']
            prepare.__globals__.update(NETWORK=NETWORK, SUFFIX='polygon_mainnet', PORT=3240, CHAIN=137,
                RPC=RPC, GENESIS=GENESIS, RELEASE=runtime, COMMIT=args.commit, FOLDER=BASE,
                CORE_KEYS=Path('/etc/blackchin-production/evm/polygon-mainnet'))
            prepare()
            # Only the new network receives public-provider pacing.
            for name in ('api.json', 'worker.json', 'review-entry.json'):
                path = BASE / name
                data, metadata = helpers['protected'](path)
                config = json.loads(data)
                config['rpcMinIntervalMs'] = 250
                helpers['replace'](path, (json.dumps(config, indent=2) + '\n').encode(), metadata)
            stage(state, 'signer')
        if state['phase'] != 'signer':
            raise RuntimeError('Unknown preparation phase; existing resources preserved.')
    finally:
        token = None
    activation['activate'](args)
    stage(state, 'active')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('commit')
    parser.add_argument('runtime_sha')
    parser.add_argument('ui_sha')
    parser.add_argument('--activate', action='store_true')
    try:
        main(parser.parse_args())
    except subprocess.CalledProcessError:
        raise SystemExit('Polygon deployment stopped by a validation/service check. Keys and audit evidence preserved; no secrets printed.') from None
    except Exception as error:
        raise SystemExit('Polygon deployment stopped: ' + str(error)) from None
