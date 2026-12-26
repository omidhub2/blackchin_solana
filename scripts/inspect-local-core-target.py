#!/usr/bin/env python3
"""Read-only connection and schema metadata for the local core cutover."""
import json
import os
import shlex
import subprocess
from pathlib import Path
from urllib.parse import urlsplit, unquote

def command(*args):
    return subprocess.check_output(args, text=True).strip()

def query(database, statement):
    value = command('/usr/sbin/runuser', '-u', 'postgres', '--', '/usr/bin/psql', '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-d', database, '-c', statement)
    return json.loads(value) if value else []

def target(value):
    url = urlsplit(value)
    return {'host':url.hostname,'database':url.path.lstrip('/'),'role':unquote(url.username or '')}

if os.geteuid() != 0:
    raise SystemExit('Run with sudo. Only connection/schema metadata is printed.')
print('Local database metadata')
for statement in [
    "SELECT json_agg(r) FROM (SELECT current_database(),count(*) AS migrations FROM schema_migrations) r",
    "SELECT json_agg(r) FROM (SELECT rolname,rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname LIKE 'blackchin%' ORDER BY rolname) r",
    "SELECT json_agg(r) FROM (SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_name IN ('dashboard_users','dashboard_authority_users','tenants') ORDER BY table_name,ordinal_position) r",
    "SELECT json_agg(r) FROM (SELECT count(*) AS users FROM dashboard_users) r"
]:
    print(json.dumps(query('blackchin_core_local',statement)))
for unit in ['blackchin-api','blackchin-dashboard-authority-review']:
    print(unit+' EnvironmentFiles '+command('/usr/bin/systemctl','show',unit,'-p','EnvironmentFiles','--value'))
    print(unit+' WorkingDirectory '+command('/usr/bin/systemctl','show',unit,'-p','WorkingDirectory','--value'))
for filename in ['/etc/blackchin-production/api.env','/etc/blackchin-production/api-remote.env','/etc/blackchin-production/unified-review.env']:
    p=Path(filename)
    if not p.exists():continue
    for line in p.read_text().splitlines():
        parts=shlex.split(line,comments=True)
        if len(parts)!=1 or '=' not in parts[0]:continue
        key,value=parts[0].split('=',1)
        if key in ['DATABASE_URL','TENANT_DATABASE_URL','DEPOSIT_WORKER_DATABASE_URL']:
            print(json.dumps({'file':filename,'setting':key,'target':target(value)}))
for filename in ['/etc/blackchin-authority-review/dashboard-database.json','/etc/blackchin-authority-review/database.json']:
    p=Path(filename)
    if not p.exists():continue
    config=json.loads(p.read_text())
    safe=target(config['connectionString']) if 'connectionString' in config else {k:config.get(k) for k in ['host','database','user']}
    print(json.dumps({'file':filename,'target':safe}))
    if 'connectionString' not in config and config.get('database'):
        db=config['database']
        print(json.dumps(query(db,"SELECT json_agg(r) FROM (SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_name='dashboard_identity_users' ORDER BY ordinal_position) r")))
print('Read-only inspection complete. No credentials printed.')
