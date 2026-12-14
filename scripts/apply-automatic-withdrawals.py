"""Verified automatic withdrawal reconciliation and signed local webhook demo.
No new withdrawal submitted. Previously authorized work resumes on activation.
Migrator credentials remain in a root-only child.
"""
import hashlib
import json
import shutil
import time
import urllib.request
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from migration_credentials import read_migrator_env

if os.geteuid() != 0 or len(sys.argv) != 4:
    raise SystemExit('Usage: sudo python3 apply-automatic-withdrawals.py ARTIFACT COMMIT SHA256')
artifact = Path(sys.argv[1]).resolve(strict=True)
commit, checksum = sys.argv[2:]
if not re.fullmatch(r'[a-f0-9]{40}', commit) or not re.fullmatch(r'[a-f0-9]{64}', checksum):
    raise SystemExit('Invalid release identity.')
with artifact.open('rb') as stream:
    if hashlib.file_digest(stream, 'sha256').hexdigest() != checksum:
        raise SystemExit('Artifact checksum mismatch.')
base = Path('/opt/blackchin-production')
release = base / 'releases' / commit
if release.resolve().parent != (base / 'releases').resolve():
    raise SystemExit('Unexpected release path.')
with tarfile.open(artifact, 'r:gz') as archive:
    member = archive.getmember('./DEPLOYED_COMMIT')
    if member.size > 100 or archive.extractfile(member).read().decode().strip() != commit:
        raise SystemExit('Artifact commit mismatch.')
    if not release.exists():
        release.mkdir(mode=0o755)
        archive.extractall(release, filter='data')
if (release / 'DEPLOYED_COMMIT').read_text().strip() != commit:
    raise SystemExit('Installed release identity mismatch.')
subprocess.run(['chown', '-R', 'root:root', str(release)], check=True)
subprocess.run(['chmod', '-R', 'a+rX', str(release)], check=True)

migration_code = r'''
import pg from 'pg';
import {getMigrationStatus,runMigrations} from './scripts/migrate.js';
const migrator = new URL(process.env.EXPIRY_FIX_MIGRATOR_URL);
const runtime = new URL(process.env.DATABASE_URL);
if (migrator.hostname !== runtime.hostname || migrator.pathname !== runtime.pathname ||
    migrator.pathname !== '/blackchin_mainnet_v2' || migrator.searchParams.get('sslmode') !== 'verify-full') {
  throw new Error('Migration target does not match runtime');
}
const pool = new pg.Pool({connectionString:migrator.href,max:1,connectionTimeoutMillis:8000});
pool.on('error',()=>{});
try {
  const identity=(await pool.query('SELECT current_user,current_database() AS db')).rows[0];
  if(identity.current_user!=='blackchin_mainnet_migrator'||identity.db!=='blackchin_mainnet_v2')throw new Error('Wrong migrator identity');
  const plan=await getMigrationStatus({pool});
  if(plan.pending.some(row=>!['0028','0029'].includes(row.version)))throw new Error('Unexpected pending migrations');
  await runMigrations({pool});
  console.log('Migrations 0028/0029 verified; original migration history and runtime privileges preserved.');
}catch{
  console.error('Migration stopped. Inspect the migration target/history; no credentials printed.');
  process.exitCode=1;
}finally{await pool.end();}
'''
environment = os.environ.copy()
environment['EXPIRY_FIX_MIGRATOR_URL'] = read_migrator_env()
subprocess.run(['/usr/bin/node', '--env-file=/etc/blackchin-production/api.env', '--input-type=module', '-'],
               input=migration_code, text=True, cwd=release, env=environment, check=True)
environment.pop('EXPIRY_FIX_MIGRATOR_URL')
# Dedicated receiver identity and state; the API gets only a read token.
receiver_user='blackchin-webhook-demo'
if subprocess.run(['id','-u',receiver_user],capture_output=True).returncode:
    subprocess.run(['useradd','--system','--user-group','--home-dir','/var/lib/blackchin-webhook-demo',
                    '--shell','/usr/sbin/nologin',receiver_user],check=True)
subprocess.run(['install','-d','-o','root','-g','blackchin','-m','0750','/etc/blackchin-webhook-demo'],check=True)
subprocess.run(['install','-d','-o',receiver_user,'-g',receiver_user,'-m','0700','/var/lib/blackchin-webhook-demo'],check=True)
subprocess.run(['/usr/bin/node','--env-file=/etc/blackchin-production/api.env',
                str(release/'scripts/provision-webhook-demo.mjs')],cwd=release,check=True)
read_token=Path('/etc/blackchin-webhook-demo/read-token').read_text().strip()
unit=Path('/etc/systemd/system/blackchin-webhook-demo.service')
unit.write_text((release/'infra/systemd/blackchin-webhook-demo.service').read_text().replace(
    '/opt/blackchin-production/current',str(release)))
unit.chmod(0o644)
dropin=Path('/etc/systemd/system/blackchin-api.service.d/91-webhook-demo.conf')
dropin.parent.mkdir(parents=True,exist_ok=True)
dropin.write_text('[Service]\nEnvironmentFile=/etc/blackchin-production/webhook-demo.env\n')
dropin.chmod(0o644)
nginx=Path('/etc/nginx/sites-available/blackchin-ip.conf')
original=nginx.read_text()
include='    include /etc/nginx/snippets/blackchin-webhook-demo.conf;'
if include not in original:
    marker='    listen 443 ssl;'
    if original.count(marker)!=1: raise SystemExit('Inspect existing HTTPS route before demo setup.')
    backup=Path('/var/backups/blackchin/webhook-demo-nginx.before')
    if not backup.exists():
        backup.parent.mkdir(parents=True,exist_ok=True)
        backup.write_text(original);backup.chmod(0o600)
    nginx.write_text(original.replace(marker,marker+'\n'+include,1))
shutil.copyfile(release/'infra/nginx/webhook-demo-location.conf','/etc/nginx/snippets/blackchin-webhook-demo.conf')
try:
    subprocess.run(['nginx','-t'],check=True)
except BaseException:
    nginx.write_text(original)
    raise
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','enable','blackchin-webhook-demo'],check=True)
subprocess.run(['systemctl','restart','blackchin-webhook-demo'],check=True)
for attempt in range(30):
    try:
        request=urllib.request.Request('http://127.0.0.1:3044/receipts',headers={'Authorization':'Bearer '+read_token})
        with urllib.request.urlopen(request,timeout=2) as response:
            if response.status==200: break
    except Exception: pass
    time.sleep(1)
else: raise SystemExit('Demo receiver did not become ready.')
subprocess.run(['systemctl','reload','nginx'],check=True)
subprocess.run(['bash', str(release / 'scripts/update-unified-release.sh'), str(artifact), commit, checksum], check=True)
test = subprocess.run(['runuser','-u','blackchin','--','/usr/bin/node',
    '--env-file=/etc/blackchin-production/api.env',str(release/'scripts/send-webhook-demo-test.mjs')],
    check=True,capture_output=True,text=True)
event_id=json.loads(test.stdout)['eventId']
for attempt in range(30):
    request=urllib.request.Request('http://127.0.0.1:3044/receipts',headers={'Authorization':'Bearer '+read_token})
    with urllib.request.urlopen(request,timeout=5) as response:
        items=json.load(response)['items']
    if any(item['eventId']==event_id and item.get('verified') is True for item in items):
        print('Webhook test delivered over HTTPS and signature verified. Event ID: '+event_id)
        break
    time.sleep(2)
else:
    raise SystemExit('Core updated; webhook test delivery is pending. Inspect the demo receiver and outbox.')
print('Automatic withdrawal reconciliation and webhook demo are active. No new payment was sent.')
print('Open https://91.239.211.189/webhook-demo in the dashboard.')
