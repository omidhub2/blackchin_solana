#!/usr/bin/env python3
"""Activate only the Exchange UI; preserve API, site, wallet and all account storage."""
import os,re,shutil,subprocess,sys,time,urllib.request
from pathlib import Path

if os.geteuid()!=0:raise SystemExit('Run with sudo.')
source=Path(sys.argv[1]).resolve(strict=True)
if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise SystemExit('Unexpected staging path.')
app=source/'apps/exchange-web'
if not (app/'.next/BUILD_ID').is_file():raise SystemExit('Build the staged Linux Exchange first.')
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
stamp=time.strftime('overview-%Y%m%d-%H%M%S')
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

try:
    unit.write_text(updated)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-exchange'],check=True)
    probe('http://127.0.0.1:3110/exchange',lambda s:'/exchange/_next/' in s)
    probe('https://91.239.211.189:9443/exchange',lambda s:'/exchange/_next/' in s)
    probe('https://91.239.211.189:9443/exchange/referral-network.svg',lambda s:'exchange-in-grid' in s)
except Exception:
    unit.write_text(original)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-exchange'],check=True)
    raise
print('Exchange overview UI active. API, site, wallet, databases, keys and financial policies unchanged. No wallet or payment created.')
