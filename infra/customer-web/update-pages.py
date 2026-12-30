#!/usr/bin/env python3
"""Update dedicated customer pages and deposit allocation without migrating account storage."""
import json,os,pwd,re,shutil,subprocess,sys,time,urllib.request
from pathlib import Path
if os.geteuid()!=0:raise SystemExit('Run with sudo.')
source=Path(sys.argv[1]).resolve(strict=True)
if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise SystemExit('Unexpected staging path.')
backend=Path('/opt/blackchin-exchange/current');old_backend=backend.resolve(strict=True)
if old_backend.parent!=Path('/opt/blackchin-exchange/releases'):raise SystemExit('Unexpected Exchange runtime.')
stamp=time.strftime('pages-%Y%m%d-%H%M%S')
new_backend=old_backend.parent/stamp
shutil.copytree(old_backend,new_backend,symlinks=True)
for item in ['apps/walwel/server/auth.mjs','apps/walwel/server/app.mjs','services/exchange/server.mjs','services/exchange/children.mjs']:
    shutil.copy2(source/item,new_backend/item)
web=Path('/opt/walwel-customer-web/ui-releases')/stamp
web.mkdir(parents=True)
site=web/'site';exchange=web/'exchange'
shutil.copytree(source/'apps/site-web/.next/standalone',site,symlinks=True)
exchange.mkdir()
shutil.copytree(source/'apps/exchange-web/public',exchange/'public',symlinks=True)
shutil.copytree(source/'apps/exchange-web/.next',exchange/'.next',ignore=shutil.ignore_patterns('cache'),symlinks=True)
for name in ['package.json','next.config.mjs']:shutil.copy2(source/'apps/exchange-web'/name,exchange/name)
# Keep the installed dependency tree in place. No deployment artifact is removed.
dependency=(Path('/opt/walwel-customer-web/current/apps/exchange-web/node_modules')).resolve(strict=True)
if not str(dependency).startswith('/opt/walwel-customer-web/releases/'):raise SystemExit('Unexpected installed web dependencies.')
(exchange/'node_modules').symlink_to(dependency)
units={}
for name,path in [('walwel-site',site),('walwel-exchange',exchange)]:
    cache=path/'.next/cache';cache.mkdir(parents=True,exist_ok=True)
    subprocess.run(['chown','-R',name+':'+name,str(cache)],check=True)
    file=Path('/etc/systemd/system/'+name+'.service');original=file.read_text()
    if 'User='+name not in original:raise SystemExit('Unexpected service identity.')
    units[name]=(file,original,re.sub(r'^ReadWritePaths=.*$','ReadWritePaths='+str(cache),re.sub(r'^WorkingDirectory=.*$','WorkingDirectory='+str(path),original,flags=re.M),flags=re.M))
backup=Path('/var/backups/blackchin-exchange')/stamp;backup.mkdir(parents=True,mode=0o700)
for name,(_,original,_) in units.items():(backup/(name+'.service')).write_text(original)
def point(path):
    temporary=backend.with_name('current.new')
    if temporary.is_symlink():temporary.unlink()
    temporary.symlink_to(path);temporary.replace(backend)
def probe(url,marker):
    for _ in range(25):
        try:
            with urllib.request.urlopen(url,timeout=5) as response:
                body=response.read().decode()
                if response.status==200 and marker(body):return
        except Exception:pass
        time.sleep(1)
    raise RuntimeError('Update health check failed: '+url)
try:
    point(new_backend)
    subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True)
    probe('http://127.0.0.1:3152/api/exchange/readiness',lambda s:json.loads(s).get('automaticDepositAddress') is True)
    for file,_,updated in units.values():file.write_text(updated)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','walwel-site','walwel-exchange'],check=True)
    probe('https://91.239.211.189:9443/site',lambda s:'wa-password-hint' in s)
    probe('https://91.239.211.189:9443/exchange',lambda s:'_next' in s)
    probe('https://91.239.211.189:9443/exchange/referral-network.svg',lambda s:'exchange-in-grid' in s)
except Exception:
    point(old_backend)
    for file,original,_ in units.values():file.write_text(original)
    subprocess.run(['systemctl','daemon-reload'],check=True)
    subprocess.run(['systemctl','restart','blackchin-exchange-api','walwel-site','walwel-exchange'],check=True)
    raise
print('Exchange customer pages and automatic deposit addresses active. Existing users and wallet mappings preserved. No HD, Child or payment created by deployment.')
