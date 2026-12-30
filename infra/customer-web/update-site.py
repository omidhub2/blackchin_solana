#!/usr/bin/env python3
import os,pwd,re,shutil,subprocess,sys,time,urllib.request
from pathlib import Path
if os.geteuid()!=0:raise SystemExit('Run with sudo.')
source=Path(sys.argv[1]).resolve(strict=True)
if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise SystemExit('Unexpected source release.')
standalone=source/'apps/site-web/.next/standalone'
if not (standalone/'server.js').is_file():raise SystemExit('Standalone site build is missing.')
account=pwd.getpwnam('walwel-site')
unit=Path('/etc/systemd/system/walwel-site.service')
original=unit.read_text()
if 'User=walwel-site' not in original:raise SystemExit('Unexpected site service identity.')
release=Path('/opt/walwel-customer-web/site-releases')/time.strftime('splash-%Y%m%d-%H%M%S')
release.parent.mkdir(parents=True,exist_ok=True)
shutil.copytree(standalone,release,symlinks=True)
cache=release/'.next/cache';cache.mkdir(parents=True,exist_ok=True)
subprocess.run(['chown','-R','walwel-site:walwel-site',str(cache)],check=True)
backup=Path('/var/backups/walwel-site');backup.mkdir(mode=0o700,exist_ok=True)
(backup/(release.name+'.service')).write_text(original)
updated=re.sub(r'^WorkingDirectory=.*$', 'WorkingDirectory='+str(release),original,flags=re.M)
updated=re.sub(r'^ReadWritePaths=.*$', 'ReadWritePaths='+str(cache),updated,flags=re.M)
try:
    unit.write_text(updated)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-site'],check=True)
    success=False
    for attempt in range(25):
        try:
            with urllib.request.urlopen('https://91.239.211.189:9443/site',timeout=5) as response:
                if response.status==200 and 'site-launch-progress' in response.read().decode():success=True;break
        except Exception:pass
        time.sleep(1)
    if not success:raise RuntimeError('Site splash HTTPS check failed.')
except Exception:
    unit.write_text(original)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-site'],check=True)
    raise
print('One-second site splash active over HTTPS. Only walwel-site was restarted; Exchange API, database and core unchanged.')
