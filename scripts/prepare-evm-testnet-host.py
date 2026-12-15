#!/usr/bin/env python3
"""Prepare NEW local EVM testnet databases only. Never starts services."""
import argparse
import json
import os
import pwd
import re
import subprocess
from pathlib import Path

COMMIT = 'a9883e58ef818b53d7c7d6ccc3358d208c9d4242'
RELEASE = Path('/opt/blackchin-evm/releases') / COMMIT
NETWORKS = {
    'bsc-testnet': '0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34',
    'ethereum-sepolia': '0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9',
}
KINDS = ('migrator', 'api', 'worker', 'reviewer', 'signer', 'authority')


def identifiers(network):
    suffix = network.replace('-', '_')
    roles = {kind: 'evm_' + suffix + '_' + kind for kind in KINDS}
    base = 'blackchin_evm_' + suffix
    databases = {'business': base, 'signer': base + '_signer', 'authority': base + '_authority'}
    return roles, databases


def run(*args, capture=False):
    return subprocess.run(args, check=True, text=True, capture_output=capture, cwd='/')


def sql(statement):
    return run('runuser', '-u', 'postgres', '--', 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
               '-At', '-d', 'postgres', '-c', statement, capture=True).stdout.strip()


def quote(value):
    if not re.fullmatch('[a-z][a-z0-9_]{0,62}', value):
        raise ValueError('Invalid generated PostgreSQL identity')
    return '"' + value + '"'


def prepare():
    if os.geteuid() != 0:
        raise SystemExit('Run --prepare with sudo. No secrets are requested.')
    if RELEASE.is_symlink() or (RELEASE / 'DEPLOYED_COMMIT').read_text().strip() != COMMIT:
        raise SystemExit('Expected installed EVM release was not found.')
    base = Path('/etc/blackchin-evm')
    if base.is_symlink():
        raise SystemExit('Refusing a symlink configuration directory.')
    # Check EVERY target before creating any identity or database. Existing state
    # is never overwritten or guessed, including after a partially completed run.
    for network in NETWORKS:
        roles, databases = identifiers(network)
        if (base / network.replace('-', '_')).exists():
            raise SystemExit('Existing testnet configuration preserved: ' + network)
        for role in roles.values():
            if sql("SELECT 1 FROM pg_roles WHERE rolname='" + role + "'"):
                raise SystemExit('Existing PostgreSQL role preserved: ' + role)
            try:
                pwd.getpwnam(role)
            except KeyError:
                continue
            raise SystemExit('Existing OS identity preserved: ' + role)
        for database in databases.values():
            if sql("SELECT 1 FROM pg_database WHERE datname='" + database + "'"):
                raise SystemExit('Existing database preserved: ' + database)
    base.mkdir(mode=0o755, exist_ok=True)
    for network, genesis in NETWORKS.items():
        roles, databases = identifiers(network)
        for role in roles.values():
            run('useradd', '--system', '--user-group', '--no-create-home',
                '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin', role)
            sql('CREATE ROLE ' + quote(role) +
                ' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
        for database in databases.values():
            sql('CREATE DATABASE ' + quote(database) + ' OWNER ' + quote(roles['migrator']))
        folder = base / network.replace('-', '_')
        folder.mkdir(mode=0o755)
        migration_folder = folder / 'migration'
        migration_folder.mkdir(mode=0o750)
        migrator = pwd.getpwnam(roles['migrator'])
        os.chown(migration_folder, 0, migrator.pw_gid)
        config = {'networkId': network, 'genesisHash': genesis, 'databases': {
            kind: {'host': '/var/run/postgresql', 'database': database, 'user': roles['migrator']}
            for kind, database in databases.items()}}
        config_path = migration_folder / 'migrator.json'
        fd = os.open(config_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o640)
        with os.fdopen(fd, 'w') as stream:
            json.dump(config, stream, indent=2)
            stream.write('\n')
        os.chown(config_path, 0, migrator.pw_gid)
        run('runuser', '-u', roles['migrator'], '--', '/usr/bin/node',
            str(RELEASE / 'services/evm/provision.mjs'), '--install', str(config_path))
        # Verify the actual runtime identity can connect but cannot edit policy.
        run('runuser', '-u', roles['api'], '--', 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
            '-d', databases['business'], '-c',
            "SELECT current_user,network_id,chain_id,"
            "has_table_privilege(current_user,'evm_policies','UPDATE') AS can_change_policy "
            "FROM evm_instance")
        print(network + ': isolated databases and runtime grants prepared.', flush=True)
    print('No service started. Solana, Walwel, Vault and existing credentials unchanged.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    if args.prepare:
        prepare()
    else:
        print(json.dumps({network: identifiers(network) for network in NETWORKS}, indent=2))
