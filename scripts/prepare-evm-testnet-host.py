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


def sql(statement, database='postgres'):
    return run('runuser', '-u', 'postgres', '--', 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
               '-At', '-d', database, '-c', statement, capture=True).stdout.strip()


def quote(value):
    if not re.fullmatch('[a-z][a-z0-9_]{0,62}', value):
        raise ValueError('Invalid generated PostgreSQL identity')
    return '"' + value + '"'


def configuration(network):
    roles, databases = identifiers(network)
    return {'networkId': network, 'genesisHash': NETWORKS[network], 'databases': {
        kind: {'host': '/var/run/postgresql', 'database': database, 'user': roles['migrator']}
        for kind, database in databases.items()}}


def validate_empty_resume(network, base):
    roles, databases = identifiers(network)
    config = base / network.replace('-', '_') / 'migration/migrator.json'
    if config.is_symlink() or config.stat().st_uid != 0 or config.stat().st_mode & 0o007:
        raise SystemExit('Unsafe existing migrator configuration; preserved.')
    if json.loads(config.read_text()) != configuration(network):
        raise SystemExit('Existing migrator target differs; preserved.')
    for role in roles.values():
        account = pwd.getpwnam(role)
        if not 0 < account.pw_uid < 1000 or account.pw_dir != '/nonexistent' or account.pw_shell != '/usr/sbin/nologin':
            raise SystemExit('Existing OS identity differs; preserved.')
        flags = sql("SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin FROM pg_roles WHERE rolname='" + role + "'")
        memberships = sql("SELECT count(*) FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='" + role + "') OR roleid=(SELECT oid FROM pg_roles WHERE rolname='" + role + "')")
        if flags != 'f' or memberships != '0':
            raise SystemExit('Existing PostgreSQL privileges differ; preserved.')
    for database in databases.values():
        owner = sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='" + database + "'")
        if owner != roles['migrator']:
            raise SystemExit('Existing database owner differs; preserved.')
        if sql("SELECT count(*) FROM pg_tables WHERE schemaname='public'", database) != '0':
            raise SystemExit('Resume requires three empty databases; existing schema preserved.')


def prepare(resume_empty=False):
    if os.geteuid() != 0:
        raise SystemExit('Run --prepare with sudo. No secrets are requested.')
    if RELEASE.is_symlink() or (RELEASE / 'DEPLOYED_COMMIT').read_text().strip() != COMMIT:
        raise SystemExit('Expected installed EVM release was not found.')
    provision = RELEASE / 'services/evm/provision.mjs'
    if not provision.is_file() or RELEASE.stat().st_uid != 0:
        raise SystemExit('Expected root-owned provision source is missing; stopped before database changes.')
    # tar restored the temporary build directory's 0700 mode onto ./.
    # This release contains public source/dependencies only, not runtime secrets.
    RELEASE.chmod(0o755)
    for parent in (RELEASE.parent, RELEASE.parent.parent, provision.parent, provision.parent.parent):
        if parent.stat().st_mode & 0o005 != 0o005:
            raise SystemExit('Release ancestor is not traversable; stopped before database changes.')
    base = Path('/etc/blackchin-evm')
    if base.is_symlink():
        raise SystemExit('Refusing a symlink configuration directory.')
    # Check EVERY target before creating any identity or database. Existing state
    # is never overwritten or guessed, including after a partially completed run.
    resumed = set()
    for network in NETWORKS:
        roles, databases = identifiers(network)
        if (base / network.replace('-', '_')).exists():
            if not resume_empty:
                raise SystemExit('Existing testnet configuration preserved: ' + network)
            validate_empty_resume(network, base)
            resumed.add(network)
            continue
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
        if network in resumed:
            config_path = base / network.replace('-', '_') / 'migration/migrator.json'
            run('runuser', '-u', roles['migrator'], '--', '/usr/bin/node', '--check', str(provision))
            run('runuser', '-u', roles['migrator'], '--', '/usr/bin/node', str(provision), '--install', str(config_path))
            print(network + ': existing empty targets initialized; identities preserved.', flush=True)
            continue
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
    parser.add_argument('--resume-empty', action='store_true')
    args = parser.parse_args()
    if args.prepare or args.resume_empty:
        prepare(args.resume_empty)
    else:
        print(json.dumps({network: identifiers(network) for network in NETWORKS}, indent=2))
