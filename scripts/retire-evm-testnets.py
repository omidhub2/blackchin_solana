#!/usr/bin/env python3
"""Retire only BSC Testnet and Sepolia; keep Mainnet identities and evidence."""
import argparse
import fcntl
import hashlib
import json
import os
import pwd
from pathlib import Path
import re
import shlex
import shutil
import socket
import stat
import subprocess
import tarfile
import tempfile
import time
import urllib.request

TARGETS = {'bsc-testnet': ('bsc_testnet', '97'), 'ethereum-sepolia': ('ethereum_sepolia', '11155111')}
MAINNETS = ('bsc-mainnet', 'ethereum-mainnet')
KINDS = ('api', 'worker', 'signer')
CORE = 'blackchin-api.service'
PRIVATE = 'blackchin-dashboard-authority-review.service'
MAIN_UNITS = (CORE, PRIVATE, *(f'blackchin-evm-{kind}@{net.replace("-", "_")}.service' for net in MAINNETS for kind in KINDS))
TEST_UNITS = tuple(unit for net, (suffix, _) in TARGETS.items() for unit in
                   (*(f'blackchin-evm-{kind}@{suffix}.service' for kind in KINDS), f'blackchin-evm-{net}-vault-agent.service'))
REGISTRY_KEYS = ((CORE, 'EVM_BRIDGE_CONFIG_FILE', Path('/etc/blackchin-production/evm-bridge.json')),
                 (PRIVATE, 'EVM_REVIEW_CONFIG_FILE', Path('/etc/blackchin-evm/review.json')))
OLD_SCRIPTS = ('prepare-evm-testnet-host.py', 'bootstrap-evm-testnet-vault.py', 'connect-evm-testnet-review.py',
               'configure-evm-testnet-services.py', 'enable-evm-testnet-workers.py', 'deploy-evm-dashboard.py')
MARKER = Path('/etc/blackchin-production/mainnet-only.json')
HERE = Path(__file__).resolve().parent


def run(*args, **kwargs):
    return subprocess.run(args, cwd='/', check=True, **kwargs)


def sql(query, database='postgres'):
    return run('runuser', '-u', 'postgres', '--', 'psql', '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1',
               '-d', database, '-c', query, capture_output=True, text=True).stdout.strip()


def checked(path, owners=(0,)):
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid not in owners or metadata.st_mode & 0o022:
        raise RuntimeError('Unsafe protected source: ' + str(path))
    return path.read_bytes(), metadata


def write(path, content, metadata=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.mainnet-only-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(content); stream.flush(); os.fsync(stream.fileno())
        os.chown(temporary, metadata.st_uid if metadata else 0, metadata.st_gid if metadata else 0)
        os.chmod(temporary, stat.S_IMODE(metadata.st_mode) if metadata else 0o644)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)


def only_mainnets(document):
    rows = document.get('networks')
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError('Unexpected EVM registry.')
    identifiers = [row.get('networkId') for row in rows]
    if len(set(identifiers)) != len(identifiers) or set(identifiers) - set(MAINNETS) - set(TARGETS):
        raise RuntimeError('Unknown or duplicate registry network; preserved.')
    if not set(MAINNETS).issubset(identifiers):
        raise RuntimeError('Both existing Mainnet entries are required.')
    return {**document, 'networks': [row for row in rows if row['networkId'] not in TARGETS]}


def code_without_testnets(name, content):
    if name == 'services/evm/domain.mjs':
        for network in TARGETS:
            content, count = re.subn(r",\s*'" + re.escape(network) + r"':\s*\{[^{}]*\}", '', content)
            if count > 1: raise RuntimeError('Unexpected EVM network declarations.')
        if any(network in content for network in TARGETS): raise RuntimeError('Unexpected EVM domain format.')
    elif name == 'src/infrastructure/security/evm-bridge.js':
        expression = r'const IDS = new Set\(\[([^\]]*)\]\);'
        match = re.search(expression, content)
        if not match or set(re.findall(r"'([^']+)'", match[1])) - set(MAINNETS) - set(TARGETS):
            raise RuntimeError('Unexpected bridge network declarations.')
        content = re.sub(expression, "const IDS = new Set(['ethereum-mainnet','bsc-mainnet']);", content, count=1)
    elif name == 'src/core/networks/catalog.js':
        content = ''.join(line for line in content.splitlines(keepends=True) if "id: 'bsc-testnet'" not in line)
    return content


def clone(source, commit):
    if source.is_symlink() or source.parent not in (Path('/opt/blackchin-production/releases'), Path('/opt/blackchin-evm/releases')):
        raise RuntimeError('Unexpected live runtime path.')
    if source.stat().st_uid != 0 or source.stat().st_mode & 0o022: raise RuntimeError('Unsafe live runtime.')
    target = source.parent / (commit + '-mainnet-only-' + hashlib.sha256(str(source).encode()).hexdigest()[:10])
    if target.exists() or target.is_symlink(): raise RuntimeError('Existing prepared runtime preserved: ' + str(target))
    shutil.copytree(source, target, copy_function=os.link, symlinks=True, ignore=shutil.ignore_patterns('__pycache__'))
    for name in ('services/evm/domain.mjs', 'src/infrastructure/security/evm-bridge.js', 'src/core/networks/catalog.js'):
        path = target / name
        if path.exists():
            original, metadata = checked(path)
            replacement = code_without_testnets(name, original.decode())
            if replacement.encode() != original:
                write(path, replacement.encode(), metadata)
                run('/usr/bin/node', '--check', str(path), capture_output=True)
    # These are obsolete provisioning entry points, not code used by Mainnet services.
    for name in OLD_SCRIPTS:
        (target / 'scripts' / name).unlink(missing_ok=True)
    # Preserve the shared Mainnet provisioning helpers under their current names.
    for path in HERE.glob('*.py'):
        if path.name.startswith(('prepare-evm-mainnet', 'bootstrap-evm-mainnet', 'connect-evm-mainnet', 'evm-runtime-helpers',
                                 'prepare-bsc-mainnet', 'bootstrap-bsc-mainnet', 'configure-bsc-mainnet', 'prepare-ethereum-mainnet',
                                 'activate-bsc-mainnet', 'activate-ethereum-mainnet')):
            write(target / 'scripts' / path.name, path.read_bytes())
    for path in (HERE.parent / 'infra/evm').glob('*.json.example'):
        write(target / 'infra/evm' / path.name, path.read_bytes())
    target.chmod(0o755)
    return target


def ready(url, timeout=180):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=10) as response:
                if response.status == 200 and ('/health/ready' not in url or json.load(response).get('ready') is True): return
        except Exception: pass
        print('Waiting for Mainnet core/dashboard readiness.', flush=True); time.sleep(3)
    raise RuntimeError('Mainnet readiness deadline exceeded.')


def health(runtime, network):
    code = "import{evmBridge}from'" + str(runtime/'src/infrastructure/security/evm-bridge.js') + "';console.log(JSON.stringify(await evmBridge(" + json.dumps(network) + ",{kind:'dashboard',role:'admin',userId:'preflight'},'health',{})));"
    output = run('runuser', '-u', 'blackchin', '--', 'env', 'EVM_BRIDGE_CONFIG_FILE='+str(REGISTRY_KEYS[0][2]),
                 '/usr/bin/node', '--input-type=module', '-e', code, capture_output=True, text=True, timeout=40)
    return json.loads(output.stdout)


def planned_paths():
    paths = []
    for network, (suffix, _) in TARGETS.items():
        paths.extend((Path('/etc/blackchin-evm')/suffix, Path('/etc/blackchin-production/evm')/network))
    return paths


def validate_removal(path):
    if path not in planned_paths() or path.is_symlink() or path.resolve() != path:
        raise RuntimeError('Unexpected testnet deletion target; stopped.')
    if path.exists() and (not path.is_dir() or path.stat().st_uid != 0): raise RuntimeError('Unsafe testnet directory.')


def peer_without_testnets(data):
    pattern = r'\b(?:blackchin_evm_bsc_testnet|blackchin_evm_ethereum_sepolia)(?:_(?:signer|authority))?\b|\bevm_(?:bsc_testnet|ethereum_sepolia)_(?:reviewer|authority)\b'
    return ''.join(line for line in data.decode().splitlines(keepends=True) if not re.search(pattern, line)).encode()


def main(args):
    if not args.activate:
        print('Targets: BSC Testnet (97) and Ethereum Sepolia (11155111). Mainnet services and identities are preserved.')
        print('Activation backs up private testnet configuration/databases, removes live testnet services/registries/databases, and deploys the Mainnet-only UI.')
        return
    if os.geteuid() != 0: raise RuntimeError('Run --activate with sudo.')
    if not re.fullmatch('[a-f0-9]{40}', args.commit) or not re.fullmatch('[a-f0-9]{64}', args.ui_sha): raise RuntimeError('Pinned UI identity required.')
    artifact = HERE.parent/'dist'/('dashboard-ui-'+args.commit+'.tar.gz')
    with artifact.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != args.ui_sha: raise RuntimeError('UI checksum mismatch.')
    if MARKER.exists(): raise RuntimeError('Previous retirement state exists; preserved for inspection.')
    lock = os.open('/run/lock/blackchin-mainnet-only.lock', os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW, 0o600)
    if os.fstat(lock).st_uid != 0 or os.fstat(lock).st_mode & 0o077: raise RuntimeError('Unsafe retirement lock.')
    fcntl.flock(lock, fcntl.LOCK_EX|fcntl.LOCK_NB)
    for unit in (*MAIN_UNITS, 'blackchin-web.service', 'blackchin-tron-api.service', 'blackchin-tron-worker.service', 'blackchin-tron-signer.service'):
        run('systemctl', 'is-active', '--quiet', unit)
    previous = {unit: Path(run('systemctl', 'show', unit, '-p', 'WorkingDirectory', '--value', capture_output=True, text=True).stdout.strip()).resolve(strict=True) for unit in MAIN_UNITS}
    baseline = {network: health(previous[CORE], network) for network in MAINNETS}
    if any(row.get('ready') is not True for row in baseline.values()): raise RuntimeError('Existing EVM Mainnet health failed; no changes made.')
    registries = []
    for unit, name, path in REGISTRY_KEYS:
        environment = run('systemctl', 'show', unit, '-p', 'Environment', '--value', capture_output=True, text=True).stdout
        values = dict(item.split('=',1) for item in shlex.split(environment) if '=' in item)
        if values.get(name) != str(path): raise RuntimeError('Unexpected live registry path.')
        data, metadata = checked(path)
        registries.append((path, data, metadata, json.dumps(only_mainnets(json.loads(data)), indent=2).encode()+b'\n'))
    for path in planned_paths(): validate_removal(path)
    peers=[]
    for kind in ('hba_file','ident_file'):
        path=Path(sql('SHOW '+kind))
        if path.resolve()!=path or not path.is_relative_to(Path('/etc/postgresql')): raise RuntimeError('Unexpected PostgreSQL peer file.')
        data,metadata=checked(path,owners=(0,pwd.getpwnam('postgres').pw_uid))
        peers.append((path,data,metadata,peer_without_testnets(data)))
    if sql('SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL') != '0': raise RuntimeError('Existing PostgreSQL authentication errors; no changes made.')
    databases = []
    for network, (suffix, chain) in TARGETS.items():
        for kind, table in (('', 'evm_instance'), ('_signer', 'evm_signer_instance'), ('_authority', 'evm_authority_instance')):
            database = 'blackchin_evm_'+suffix+kind
            owner = sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='"+database+"'")
            if owner != 'evm_'+suffix+'_migrator' or sql('SELECT network_id||\'|\'||chain_id FROM '+table, database) != network+'|'+chain:
                raise RuntimeError('Testnet database identity mismatch; no deletion performed.')
            databases.append(database)
    targets = {source: clone(source, args.commit) for source in set(previous.values())}
    drops = {unit: Path('/etc/systemd/system')/(unit+'.d/zz-mainnet-only.conf') for unit in MAIN_UNITS}
    if any(path.exists() or path.is_symlink() for path in drops.values()): raise RuntimeError('Existing Mainnet-only service override preserved.')
    backup_root = Path('/var/backups/blackchin')
    backup_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if backup_root.is_symlink() or backup_root.stat().st_uid != 0: raise RuntimeError('Unsafe backup root.')
    backup = Path(tempfile.mkdtemp(prefix='retired-evm-testnets-', dir=backup_root)); backup.chmod(0o700)
    states = {unit: run('systemctl', 'show', unit, '-p', 'ActiveState', '--value', capture_output=True, text=True).stdout.strip() for unit in TEST_UNITS}
    agent_tokens={}
    for network in TARGETS:
        path=Path('/run')/('blackchin-evm-'+network)/'vault-token'
        if path.is_file() and not path.is_symlink(): agent_tokens[network]=path.read_text().strip()
    try:
        run('systemctl', 'stop', *TEST_UNITS, timeout=90)
        for database in databases:
            path = backup/(database+'.dump')
            with path.open('xb') as stream:
                path.chmod(0o600)
                run('runuser','-u','postgres','--','pg_dump','--format=custom','--dbname='+database,stdout=stream)
        with tarfile.open(backup/'private-config.tar.gz', 'x:gz') as archive:
            (backup/'private-config.tar.gz').chmod(0o600)
            for path in planned_paths():
                if path.exists(): archive.add(path,arcname=str(path).lstrip('/'),recursive=True)
            for path,data,metadata,replacement in registries: archive.add(path,arcname=str(path).lstrip('/'))
            for path,data,metadata,replacement in peers: archive.add(path,arcname=str(path).lstrip('/'))
        for path,data,metadata,replacement in registries: write(path,replacement,metadata)
        for unit,path in drops.items(): write(path,('[Service]\nWorkingDirectory='+str(targets[previous[unit]])+'\n').encode())
        run('systemctl','daemon-reload');run('systemctl','restart',*MAIN_UNITS,timeout=90)
        ready('http://127.0.0.1:3000/health/ready')
        for network in MAINNETS:
            deadline=time.monotonic()+180
            while time.monotonic()<deadline:
                try:
                    result=health(targets[previous[CORE]],network)
                    if result.get('ready') is True and result.get('withdrawalsEnabled')==baseline[network].get('withdrawalsEnabled') and (not baseline[network].get('executionReady') or result.get('executionReady') is True): break
                except Exception: pass
                print('Waiting for '+network+' readiness.',flush=True);time.sleep(3)
            else: raise RuntimeError('Mainnet health did not recover: '+network)
        run('python3',str(HERE/'deploy-dashboard-ui.py'),str(artifact),args.commit,args.ui_sha,'--activate')
        ready('https://91.239.211.189/login')
        for port in (3200,3202,3203,3210,3212,3213):
            with socket.socket() as connection:
                connection.settimeout(1)
                if connection.connect_ex(('127.0.0.1',port)) == 0: raise RuntimeError('A retired testnet listener is still active; no database deleted.')
    except BaseException:
        for path,data,metadata,replacement in registries: write(path,data,metadata)
        for path in drops.values(): path.unlink(missing_ok=True)
        subprocess.run(['systemctl','daemon-reload'],cwd='/')
        subprocess.run(['systemctl','restart',*MAIN_UNITS],cwd='/',timeout=90)
        for unit,state in states.items():
            if state == 'active': subprocess.run(['systemctl','start',unit],cwd='/',timeout=60)
        print('Retirement stopped before deletion. Registries/runtime routes restored. Private backup: '+str(backup))
        raise
    # All production probes passed. From this point, leave Mainnet routes active
    # even if a cleanup item fails; never restore a deleted testnet database.
    write(MARKER,json.dumps({'status':'cleanup','commit':args.commit,'backup':str(backup),'targets':list(TARGETS)}).encode())
    MARKER.chmod(0o600)
    run('systemctl','disable',*TEST_UNITS)
    for network,(suffix,_) in TARGETS.items():
        # Revoke the Agent's own token using its existing, scoped permission.
        if network in agent_tokens:
            token=agent_tokens.pop(network)
            request=urllib.request.Request('http://127.0.0.1:8200/v1/auth/token/revoke-self',data=b'{}',headers={'X-Vault-Token':token},method='POST')
            try:
                with urllib.request.urlopen(request,timeout=10): pass
            except Exception: print('Agent token revocation could not be confirmed; Agent remains stopped: '+network)
            token=None
        for kind in KINDS:
            path=Path('/etc/systemd/system')/(f'blackchin-evm-{kind}@{suffix}.service.d')
            if path.exists():
                if path.is_symlink() or path.resolve()!=path: raise RuntimeError('Unexpected testnet override path.')
                shutil.rmtree(path)
        agent=Path('/etc/systemd/system')/('blackchin-evm-'+network+'-vault-agent.service')
        agent.unlink(missing_ok=True)
    run('systemctl','mask',*TEST_UNITS)
    for path in planned_paths():
        validate_removal(path)
        if path.exists(): shutil.rmtree(path)
    for database in databases: sql('DROP DATABASE "'+database+'" WITH (FORCE)')
    # Keep NOLOGIN role names as audit ownership references, without deleting
    # grants in unrelated databases or changing any Mainnet role.
    for suffix,_ in TARGETS.values():
        for kind in ('api','worker','signer','reviewer','authority','migrator'):
            sql('ALTER ROLE "evm_'+suffix+'_'+kind+'" NOLOGIN')
    try:
        for path,data,metadata,replacement in peers: write(path,replacement,metadata)
        if sql('SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL') != '0': raise RuntimeError('PostgreSQL peer validation failed.')
        sql('SELECT pg_reload_conf()')
    except Exception:
        for path,data,metadata,replacement in peers: write(path,data,metadata)
        sql('SELECT pg_reload_conf()')
        raise
    run('systemctl','daemon-reload')
    run('systemctl','is-active','--quiet',*MAIN_UNITS,'blackchin-web','blackchin-tron-api','blackchin-tron-worker','blackchin-tron-signer')
    write(MARKER,json.dumps({'status':'complete','commit':args.commit,'backup':str(backup),'targets':list(TARGETS)}).encode(),MARKER.stat())
    print('Mainnet-only deployment verified. BSC Testnet and Sepolia services are masked; their live configuration, peer access and six databases were removed.')
    print('Private recovery backup: '+str(backup))
    print('Retired Transit keys remain in Vault without running Agents; no administrator token was requested. Mainnet wallets, keys, policies and migrations were preserved. No payment submitted.')


if __name__ == '__main__':
    parser=argparse.ArgumentParser();parser.add_argument('commit');parser.add_argument('ui_sha');parser.add_argument('--activate',action='store_true')
    try: main(parser.parse_args())
    except subprocess.CalledProcessError: raise SystemExit('Mainnet-only deployment stopped by a service/validation check; no secrets printed.') from None
    except Exception as error: raise SystemExit('Mainnet-only deployment stopped: '+str(error)) from None
