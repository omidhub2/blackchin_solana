#!/usr/bin/env python3
"""Add exact local peer mappings for the private reviewer, with rollback."""
import argparse
import os
from pathlib import Path
import time
import subprocess
import tempfile

NETWORKS = ('bsc_mainnet', 'ethereum_mainnet')
MAP = 'blackchin_evm_mainnet_review'
MARKER = '# BLACKCHIN EVM MAINNET REVIEW'
BACKUP_SUFFIX = '.before-evm-review'


def rows():
    result = []
    for network in NETWORKS:
        database = 'blackchin_evm_' + network
        result.extend([(database + '_authority', 'evm_' + network + '_authority'),
                       (database, 'evm_' + network + '_reviewer')])
    return result


def blocks():
    hba = MARKER + '\n' + '\n'.join('local ' + database + ' ' + role + ' peer map=' + MAP for database, role in rows()) + '\n'
    ident = MARKER + '\n' + '\n'.join(MAP + ' blackchin-authority-review ' + role for _, role in rows()) + '\n'
    return hba, ident


def sql(query):
    return subprocess.run(['runuser', '-u', 'postgres', '--', 'psql', '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-At', '-d', 'postgres', '-c', query],
                          check=True, capture_output=True, text=True, cwd='/').stdout.strip()


def replace(path, data, original_stat):
    fd, temporary = tempfile.mkstemp(prefix='.evm-review-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chown(temporary, original_stat.st_uid, original_stat.st_gid)
        os.chmod(temporary, original_stat.st_mode & 0o777)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def prepare():
    if os.geteuid() != 0:
        raise SystemExit('Run --prepare with sudo.')
    paths = [Path(sql('SHOW hba_file')), Path(sql('SHOW ident_file'))]
    for path in paths:
        if path.is_symlink() or not path.resolve().is_relative_to(Path('/etc/postgresql')):
            raise SystemExit('Unexpected PostgreSQL authentication file; preserved.')
    originals = [path.read_bytes() for path in paths]
    stats = [path.stat() for path in paths]
    if any(MARKER.encode() in data for data in originals):
        raise SystemExit('Existing EVM mappings preserved; inspect before resuming.')
    if sql('SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL') != '0':
        raise SystemExit('Existing PostgreSQL authentication errors require inspection.')
    for database, role in rows():
        if sql("SELECT count(*) FROM pg_database WHERE datname='" + database + "'") != '1' or sql("SELECT count(*) FROM pg_roles WHERE rolname='" + role + "'") != '1':
            raise SystemExit('Expected Mainnet database/role is missing.')
    for path in paths:
        backup = Path(str(path) + BACKUP_SUFFIX)
        if backup.exists():
            raise SystemExit('Existing PostgreSQL backup preserved; inspect before resuming.')
        fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(path.read_bytes())
    changed = False
    try:
        changed = True
        for path, data, stat, block in zip(paths, originals, stats, blocks()):
            replace(path, block.encode() + data, stat)
        if sql('SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL') != '0':
            raise RuntimeError('New peer rule validation failed.')
        sql('SELECT pg_reload_conf()')
        for database, role in rows():
            for attempt in range(10):
                result = subprocess.run(['runuser', '-u', 'blackchin-authority-review', '--', 'psql', '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-U', role, '-d', database, '-At', '-c', 'SELECT current_user'],
                                        capture_output=True, text=True, cwd='/')
                if result.returncode == 0 and result.stdout.strip() == role:
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError('Private reviewer peer access verification failed.')
        for network in NETWORKS:
            denied = subprocess.run(['runuser', '-u', 'blackchin-authority-review', '--', 'psql', '-X', '-w', '-U', 'evm_' + network + '_signer', '-d', 'blackchin_evm_' + network + '_signer', '-c', 'SELECT 1'],
                                    capture_output=True, cwd='/')
            if denied.returncode == 0:
                raise RuntimeError('Unexpected private reviewer access to signer database.')
        print(str(len(rows())) + ' exact peer mappings verified. Reviewer/Authority access allowed; signer database access denied.')
        print('PostgreSQL configuration reloaded without restart. No wallet service restarted or payment sent.')
    except Exception:
        if changed:
            for path, data, stat in zip(paths, originals, stats):
                replace(path, data, stat)
            sql('SELECT pg_reload_conf()')
        raise SystemExit('Peer setup failed; original authentication files restored. No existing grants changed.') from None


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    if args.prepare:
        prepare()
    else:
        print('\n'.join(blocks()))
