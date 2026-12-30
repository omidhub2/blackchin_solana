#!/usr/bin/env python3
"""Activate owned Exchange support tickets and account-wide customer pages."""
import hashlib,json,os,re,shutil,subprocess,sys,time,urllib.request
from pathlib import Path

if os.geteuid()!=0:raise SystemExit('Run with sudo.')
source=Path(sys.argv[1]).resolve(strict=True)
if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise SystemExit('Unexpected staging path.')
app=source/'apps/exchange-web'
if not (app/'.next/BUILD_ID').is_file():raise SystemExit('Build the staged Linux Exchange first.')

# Additive, checksummed migration only in the independent Exchange database.
def sql(query):
    result=subprocess.run([shutil.which('runuser') or '/usr/sbin/runuser','-u','postgres','--','psql','-X','-v','ON_ERROR_STOP=1','-At','-d','blackchin_exchange'],input=query,text=True,capture_output=True,check=True)
    return result.stdout.strip()
if sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")!='exchange_owner':raise SystemExit('Unexpected Exchange database owner.')
body=(source/'services/exchange/support.sql').read_text()
checksum=hashlib.sha256(body.encode()).hexdigest()
existing=sql("SELECT checksum FROM exchange_schema_migrations WHERE version='support_v1'")
if existing and existing!=checksum:raise SystemExit('Support migration checksum mismatch.')
if not existing:
    if sql("SELECT to_regclass('public.exchange_support_tickets')"):raise SystemExit('Unmanaged support tables found; stop without adopting them.')
    sql("BEGIN; SET ROLE exchange_owner; "+body+"\nINSERT INTO exchange_schema_migrations VALUES('support_v1','"+checksum+"'); COMMIT;")
sql('REVOKE ALL ON exchange_support_tickets,exchange_support_messages FROM exchange_api; GRANT SELECT,INSERT,UPDATE ON exchange_support_tickets TO exchange_api; GRANT SELECT,INSERT ON exchange_support_messages TO exchange_api; GRANT USAGE ON SEQUENCE exchange_support_messages_id_seq TO exchange_api;')
if sql("SELECT has_schema_privilege('exchange_api','public','CREATE')")!='f':raise SystemExit('Unexpected API DDL privileges.')
print('Independent Exchange support schema and restricted runtime grants verified.')
backend=Path('/opt/blackchin-exchange/current');old_backend=backend.resolve(strict=True)
if old_backend.parent!=Path('/opt/blackchin-exchange/releases'):raise SystemExit('Unexpected Exchange backend path.')

unit=Path('/etc/systemd/system/walwel-exchange.service')
original=unit.read_text()
if not re.search(r'^User=walwel-exchange$',original,re.M):raise SystemExit('Unexpected Exchange service identity.')
match=re.search(r'^WorkingDirectory=(.+)$',original,re.M)
if not match:raise SystemExit('Exchange working directory not found.')
previous=Path(match.group(1)).resolve(strict=True)
allowed=Path('/opt/walwel-customer-web')
if not previous.is_relative_to(allowed):raise SystemExit('Unexpected existing Exchange runtime.')
dependency=(previous/'node_modules').resolve(strict=True)
if not dependency.is_relative_to(allowed):raise SystemExit('Unexpected Exchange dependencies.')
stamp=time.strftime('support-%Y%m%d-%H%M%S')
new_backend=old_backend.parent/stamp
shutil.copytree(old_backend,new_backend,symlinks=True)
for name in ['apps/walwel/server/app.mjs','services/exchange/server.mjs','services/exchange/support.mjs']:
    shutil.copy2(source/name,new_backend/name)
target=allowed/'ui-releases'/stamp/'exchange'
target.mkdir(parents=True)
shutil.copytree(app/'.next',target/'.next',ignore=shutil.ignore_patterns('cache'),symlinks=True)
shutil.copytree(app/'public',target/'public',symlinks=True)
for name in ['package.json','next.config.mjs']:shutil.copy2(app/name,target/name)
(target/'node_modules').symlink_to(dependency)
cache=target/'.next/cache';cache.mkdir(parents=True,exist_ok=True)
subprocess.run(['chown','-R','walwel-exchange:walwel-exchange',str(cache)],check=True)
updated,count=re.subn(r'^WorkingDirectory=.*$','WorkingDirectory='+str(target),original,flags=re.M)
if count!=1:raise SystemExit('Unexpected working directory count.')
updated,count=re.subn(r'^ReadWritePaths=.*$','ReadWritePaths='+str(cache),updated,flags=re.M)
if count!=1:raise SystemExit('Unexpected runtime cache configuration.')
backup=Path('/var/backups/blackchin-exchange')/stamp
backup.mkdir(parents=True,mode=0o700)
(backup/'walwel-exchange.service').write_text(original)
os.chmod(backup/'walwel-exchange.service',0o600)

def probe(url,marker):
    for _ in range(25):
        try:
            with urllib.request.urlopen(url,timeout=5) as response:
                if response.status==200 and marker(response.read().decode()):return
        except Exception:pass
        time.sleep(1)
    raise RuntimeError('Exchange UI readiness failed: '+url)

def point_backend(path):
    temporary=backend.with_name('current.new')
    if temporary.is_symlink():temporary.unlink()
    temporary.symlink_to(path);temporary.replace(backend)

try:
    point_backend(new_backend)
    subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True)
    probe('http://127.0.0.1:3152/api/exchange/readiness',lambda s:json.loads(s).get('supportReady') is True)
    unit.write_text(updated)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-exchange'],check=True)
    probe('http://127.0.0.1:3110/exchange',lambda s:'/exchange/_next/' in s)
    probe('https://91.239.211.189:9443/exchange',lambda s:'/exchange/_next/' in s)
    probe('https://91.239.211.189:9443/exchange/referral-network.svg',lambda s:'exchange-in-grid' in s)
except Exception:
    point_backend(old_backend)
    unit.write_text(original)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','blackchin-exchange-api','walwel-exchange'],check=True)
    raise
print('Exchange customer tickets and account pages active. Wallet, site, core keys and financial policies preserved. Staff reply console and file uploads are not configured. No wallet or payment created.')
