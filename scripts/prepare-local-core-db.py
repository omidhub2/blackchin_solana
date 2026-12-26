#!/usr/bin/env python3
"""Prepare an isolated core schema on local PostgreSQL using the running release."""
import os
import re
import stat
import subprocess
from pathlib import Path

DATABASE = 'blackchin_core_local'

def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)

def sql(statement):
    return run('/usr/sbin/runuser', '-u', 'postgres', '--', '/usr/bin/psql',
               '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres',
               input=statement, capture_output=True).stdout.strip()

def main():
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo to prepare local PostgreSQL.')
    release = Path(run('/usr/bin/systemctl', 'show', 'blackchin-api',
                       '-p', 'WorkingDirectory', '--value', capture_output=True).stdout.strip()).resolve(strict=True)
    if release.parent != Path('/opt/blackchin-production/releases'):
        raise SystemExit('Unexpected running release path.')
    for path in [release, release/'scripts/migrate.js', release/'migrations']:
        metadata = path.stat()
        if metadata.st_uid != 0 or stat.S_IMODE(metadata.st_mode) & 0o022:
            raise SystemExit('Running release must be root-owned and protected.')
    if sql("SELECT datname FROM pg_database WHERE datname='"+DATABASE+"';"):
        raise SystemExit('Local database already exists. Preserved; inspect before resuming.')
    run('/usr/sbin/runuser', '-u', 'postgres', '--', '/usr/bin/createdb',
        '--encoding=UTF8', '--template=template0', DATABASE)
    sql('REVOKE ALL ON DATABASE '+DATABASE+' FROM PUBLIC;')
    environment = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin',
                   'DATABASE_URL':'postgresql://postgres@localhost/'+DATABASE+'?host=/var/run/postgresql'}
    run('/usr/sbin/runuser', '-u', 'postgres', '--', '/usr/bin/node',
        str(release/'scripts/migrate.js'), 'up', env=environment, cwd='/')
    print('Local core schema prepared: '+DATABASE)
    print('Existing production configuration is still selected. Local schema has no imported business data.')

if __name__ == '__main__':
    main()
