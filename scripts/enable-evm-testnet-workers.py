#!/usr/bin/env python3
"""Start verified EMPTY testnet scanners, then enable only testnet execution."""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import time

BASE = Path('/etc/blackchin-evm')
EVM = Path('/opt/blackchin-evm/current')
CORE = Path('/opt/blackchin-production/current')
NETWORKS = ('bsc-testnet', 'ethereum-sepolia')


def run(*args, **kwargs):
    return subprocess.run(args, check=True, cwd='/', **kwargs)


def sql(database, query):
    return run('runuser', '-u', 'postgres', '--', 'psql', '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-At', '-d', database, '-c', query,
               capture_output=True, text=True).stdout.strip()


def replace(path, data, metadata):
    temporary = path.with_name(path.name + '.enable-' + str(os.getpid()))
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, metadata.st_mode & 0o777)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    os.chown(temporary, metadata.st_uid, metadata.st_gid)
    temporary.replace(path)


def health(network):
    code = "import{evmBridge}from'" + str(CORE / 'src/infrastructure/security/evm-bridge.js') + "';try{const r=await evmBridge('" + network + "',{kind:'dashboard',role:'admin',userId:'preflight'},'health',{});console.log(JSON.stringify(r));}catch{process.exit(1);}"
    result = run('runuser', '-u', 'blackchin', '--', 'env', 'EVM_BRIDGE_CONFIG_FILE=/etc/blackchin-production/evm-bridge.json',
                 '/usr/bin/node', '--input-type=module', '-e', code, capture_output=True, text=True)
    return json.loads(result.stdout)


def workers_ok(status):
    now = time.time()
    from datetime import datetime
    rows = status.get('workers', [])
    return status.get('ready') is True and all(any(
        row['name'] == name and row['status'] == 'ok' and row.get('last_success') and
        0 <= now - datetime.fromisoformat(row['last_success'].replace('Z', '+00:00')).timestamp() < 60
        for row in rows) for name in ('custody', 'withdrawals', 'scanner', 'webhooks'))


def enable():
    if os.geteuid() != 0:
        raise SystemExit('Run --activate with sudo. No Root Token required.')
    import fcntl
    descriptor = os.open('/run/lock/blackchin-evm-testnet-enable.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    if os.fstat(descriptor).st_uid != 0 or os.fstat(descriptor).st_mode & 0o077:
        raise RuntimeError('Unsafe activation lock file.')
    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    helper = runpy.run_path(str(Path(__file__).with_name('configure-evm-testnet-services.py')))
    rpc, expected = helper['rpc'], helper['NETWORKS']
    unit = Path('/etc/systemd/system/blackchin-evm-worker@.service')
    if unit.exists() or unit.is_symlink():
        raise RuntimeError('Existing worker unit preserved; inspect before retrying.')
    settings, saved, starts = {}, {}, {}
    for network in NETWORKS:
        suffix = network.replace('-', '_')
        api_path, worker_path = BASE / suffix / 'api.json', BASE / suffix / 'worker.json'
        for path in (api_path, worker_path):
            if path.is_symlink() or path.stat().st_uid != 0 or path.stat().st_mode & 0o007:
                raise RuntimeError('Unsafe private configuration.')
            saved[path] = (path.read_bytes(), path.stat())
        api, worker = json.loads(saved[api_path][0]), json.loads(saved[worker_path][0])
        url, chain, genesis, _ = expected[network]
        if api['networkId'] != network or worker['networkId'] != network or api['executionEnabled'] is not False or worker['rpcUrl'] != url or api['rpcUrl'] != url or worker['genesisHash'] != genesis:
            raise RuntimeError('Only explicitly disabled, pinned testnets may be activated.')
        database = 'blackchin_evm_' + suffix
        tables = ('evm_roots', 'evm_accounts', 'evm_operations', 'evm_withdrawals', 'evm_chain_events', 'evm_scanner_cursor')
        if sql(database, 'SELECT ' + '+'.join('(SELECT count(*) FROM ' + table + ')' for table in tables)) != '0':
            raise RuntimeError('Initial activation requires empty testnet wallet/evidence tables; data preserved.')
        if int(rpc(url, 'eth_chainId'), 16) != int(chain) or rpc(url, 'eth_getBlockByNumber', ['0x0', False])['hash'] != genesis:
            raise RuntimeError('Testnet RPC identity mismatch.')
        height = max(0, int(rpc(url, 'eth_blockNumber'), 16) - worker['confirmations'])
        if network == 'ethereum-sepolia':
            height = min(height, int(rpc(url, 'eth_getBlockByNumber', ['finalized', False])['number'], 16))
        starts[network] = height
        settings[network] = (api_path, worker_path, api, worker)
        if health(network).get('executionReady') is not False:
            raise RuntimeError('Expected execution-disabled testnet API.')
    backup = Path('/var/backups/blackchin') / ('evm-workers-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
    backup.mkdir(mode=0o700, parents=True)
    for path, (data, _) in saved.items():
        destination = backup / (path.parent.name + '-' + path.name)
        fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
    worker_units = ['blackchin-evm-worker@' + network.replace('-', '_') + '.service' for network in NETWORKS]
    api_units = ['blackchin-evm-api@' + network.replace('-', '_') + '.service' for network in NETWORKS]
    try:
        for network, (_, path, _, worker) in settings.items():
            worker['scannerStartHeight'] = str(starts[network])
            replace(path, (json.dumps(worker, indent=2) + '\n').encode(), saved[path][1])
        fd = os.open(unit, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        with os.fdopen(fd, 'wb') as stream:
            stream.write((EVM / 'infra/evm/blackchin-evm-worker@.service').read_bytes())
        run('systemctl', 'daemon-reload')
        run('systemctl', 'start', *worker_units, timeout=60)
        # Two healthy observations; API execution remains off during warm-up.
        stable = 0
        for _ in range(30):
            try:
                healthy = all(workers_ok(health(network)) for network in NETWORKS)
            except Exception:
                healthy = False
            stable = stable + 1 if healthy else 0
            if stable >= 2:
                break
            time.sleep(3)
        else:
            raise RuntimeError('Testnet workers did not become healthy; execution not enabled.')
        for network, (path, _, api, _) in settings.items():
            api['executionEnabled'] = True
            replace(path, (json.dumps(api, indent=2) + '\n').encode(), saved[path][1])
        run('systemctl', 'restart', *api_units, timeout=60)
        for network in NETWORKS:
            for _ in range(15):
                try:
                    status = health(network)
                    if status.get('executionReady') is True and workers_ok(status):
                        break
                except Exception:
                    pass
                time.sleep(2)
            else:
                raise RuntimeError('Execution readiness check failed.')
            print(network + ': custody, scanner, withdrawals and webhooks healthy; testnet execution ready.', flush=True)
        run('systemctl', 'enable', *worker_units)
        print('Testnet-only activation complete. No wallet created or payment submitted. Solana/corporate services unchanged.')
    except BaseException:
        subprocess.run(['systemctl', 'stop', *worker_units], timeout=60)
        subprocess.run(['systemctl', 'disable', *worker_units])
        for path, (data, metadata) in saved.items():
            replace(path, data, metadata)
        run('systemctl', 'restart', *api_units, timeout=60)
        print('Activation failed. EVM APIs restored to execution-disabled mode; scanner evidence and keys preserved.', flush=True)
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    if args.activate:
        enable()
    else:
        print('Plan: validate empty testnets, start workers, verify health, enable only testnet execution. No Mainnet configuration changes.')
