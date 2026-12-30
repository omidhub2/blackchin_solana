#!/usr/bin/env python3
"""Install already-built customer web surfaces on the existing Walwel origin."""
import os, re, shutil, subprocess, sys, time, urllib.request
from pathlib import Path

def run(*args):
    subprocess.run(args, check=True)

def probe(url):
    for _ in range(30):
        try:
            with urllib.request.urlopen(url, timeout=4) as response:
                if response.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('Web health check did not pass: '+url)

def main():
    if os.geteuid()!=0:
        raise SystemExit('Run this activation script with sudo.')
    source=Path(sys.argv[1]).resolve(strict=True)
    if source.parent != Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):
        raise SystemExit('Unexpected staged release path.')
    for item in ['apps/site-web/.next/standalone/server.js','apps/exchange-web/.next/BUILD_ID']:
        if not (source/item).is_file():
            raise SystemExit('Build is incomplete: '+item)
    nginx=Path('/etc/nginx/sites-available/walwel')
    enabled=Path('/etc/nginx/sites-enabled/walwel').resolve(strict=True)
    if enabled!=nginx.resolve(strict=True):
        raise SystemExit('Unexpected Walwel nginx file. No changes applied.')
    probe('http://127.0.0.1:3152/api/exchange/auth/session')
    original=nginx.read_text()
    if 'listen 9443 ssl;' not in original or original.count('location / {')!=1:
        raise SystemExit('Unexpected existing Walwel routing. No changes applied.')
    units={'walwel-site':'apps/site-web/.next/standalone','walwel-exchange':'apps/exchange-web'}
    for name in units:
        if subprocess.run(['id','-u',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:
            run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin',name)
    base=Path('/opt/walwel-customer-web')
    release=base/'releases'/source.name
    if release.exists():
        raise SystemExit('Release already installed. Existing release preserved.')
    release.parent.mkdir(parents=True,exist_ok=True)
    shutil.copytree(source,release,symlinks=True)
    for name,app in units.items():
        cache=release/app/'.next/cache' if name=='walwel-exchange' else release/app/'.next/cache'
        cache.mkdir(parents=True,exist_ok=True)
        run('chown','-R',name+':'+name,str(cache))
    current=base/'current'
    previous=os.readlink(current) if current.is_symlink() else None
    previous_units={name:subprocess.run(['systemctl','is-active','--quiet',name]).returncode==0 for name in units}
    stamp=time.strftime('%Y%m%dT%H%M%S')
    backup=Path('/var/backups/blackchin/customer-web-'+stamp)
    backup.mkdir(parents=True,mode=0o700)
    shutil.copy2(nginx,backup/'walwel.nginx')
    for name,app in units.items():
        unit=Path('/etc/systemd/system/'+name+'.service')
        if unit.exists(): shutil.copy2(unit,backup/unit.name)
        command='/usr/bin/node server.js' if name=='walwel-site' else '/usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3110'
        unit.write_text(f'''[Unit]
Description=Walwel customer {name}
After=network.target
[Service]
User={name}
Group={name}
WorkingDirectory={current/app}
Environment=NODE_ENV=production
Environment=EXCHANGE_BASE_PATH=/exchange
Environment=NEXT_TELEMETRY_DISABLED=1
Environment=NODE_OPTIONS=--max-old-space-size=384
Environment=HOSTNAME=127.0.0.1
Environment=PORT=3200
ExecStart={command}
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths={release/app}/.next/cache
UMask=0077
[Install]
WantedBy=multi-user.target
''')
    def point(path):
        temporary=base/'current.new'
        if temporary.is_symlink():temporary.unlink()
        temporary.symlink_to(path)
        temporary.replace(current)
    marker='# BEGIN WALWEL CUSTOMER WEB'
    if marker in original:
        original=re.sub(r'    # BEGIN WALWEL CUSTOMER WEB.*?    # END WALWEL CUSTOMER WEB\n','',original,flags=re.S)
    snippet='''    # BEGIN WALWEL CUSTOMER WEB
    location /api/exchange/ { proxy_pass http://127.0.0.1:3152; proxy_set_header Host $http_host; proxy_set_header Origin $http_origin; proxy_set_header X-Forwarded-For $remote_addr; }
    location /site { proxy_pass http://127.0.0.1:3200; proxy_set_header Host $http_host; proxy_set_header X-Forwarded-Proto https; }
    location /exchange { proxy_pass http://127.0.0.1:3110; proxy_set_header Host $http_host; proxy_set_header X-Forwarded-Proto https; }
    location /assets/ { proxy_pass http://127.0.0.1:3200/site/assets/; proxy_set_header Host $http_host; }
    location /api/market { rewrite ^/api/market(.*)$ /site/api/market$1 break; proxy_pass http://127.0.0.1:3200; proxy_set_header Host $http_host; }
    # END WALWEL CUSTOMER WEB
'''
    try:
        point(release)
        run('systemctl','daemon-reload')
        for name in units:run('systemctl','restart',name)
        probe('http://127.0.0.1:3200/site')
        probe('http://127.0.0.1:3110/exchange')
        nginx.write_text(original.replace('    location / {',snippet+'    location / {',1))
        run('nginx','-t')
        run('systemctl','reload','nginx')
        probe('https://91.239.211.189:9443/site')
        probe('https://91.239.211.189:9443/exchange')
        for name in units:run('systemctl','enable',name)
    except Exception:
        shutil.copy2(backup/'walwel.nginx',nginx)
        run('nginx','-t')
        run('systemctl','reload','nginx')
        if previous:point(previous)
        for name in units:
            saved=backup/(name+'.service')
            if saved.exists():shutil.copy2(saved,Path('/etc/systemd/system')/saved.name)
            else:Path('/etc/systemd/system/'+name+'.service').unlink(missing_ok=True)
        run('systemctl','daemon-reload')
        for name,was_active in previous_units.items():
            subprocess.run(['systemctl','restart' if was_active else 'stop',name],check=False)
        raise
    print('Customer web verified over HTTPS. Existing wallet and core routes preserved.')
    print('Website https://91.239.211.189:9443/site')
    print('Exchange https://91.239.211.189:9443/exchange')
    print('Independent Exchange account API is used. No local users, keys or payments imported.')

if __name__=='__main__':main()

