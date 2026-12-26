#!/usr/bin/env python3
import hashlib
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl, urlencode, urlunsplit

if os.geteuid()!=0:raise SystemExit('Run with sudo.')
p=Path('/etc/blackchin-authority-review/dashboard-database.json')
config=json.loads(p.read_text());url=urlsplit(config['connectionString'])
if url.path!='/blackchin_core_local':raise SystemExit('Expected local core reader target.')
query=dict(parse_qsl(url.query));old=Path(query.get('sslrootcert',''))
public=Path('/etc/ssl/certs/ssl-cert-snakeoil.pem')
if hashlib.sha256(old.read_bytes()).digest()!=hashlib.sha256(public.read_bytes()).digest():raise SystemExit('Certificate content mismatch; configuration preserved.')
metadata=p.stat();query['sslrootcert']=str(public)
config['connectionString']=urlunsplit((url.scheme,url.netloc,url.path,urlencode(query),url.fragment))
backup=Path('/var/backups/blackchin')/('local-reader-before-ca-'+str(time.time_ns())+'.json')
fd=os.open(backup,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as stream:stream.write(p.read_text())
temporary=p.with_name(p.name+'.ca-fix')
fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as stream:stream.write(json.dumps(config)+'\n')
os.chown(temporary,metadata.st_uid,metadata.st_gid);os.chmod(temporary,metadata.st_mode&0o777);temporary.replace(p)
subprocess.run(['/usr/bin/systemctl','restart','blackchin-dashboard-authority-review'],check=True)
token=Path('/etc/blackchin-production/session-read.token').read_text().strip()
for attempt in range(30):
    try:
        request=urllib.request.Request('http://127.0.0.1:3002/internal/health',data=b'{}',headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        with urllib.request.urlopen(request,timeout=5) as response:
            if json.load(response).get('ready'):
                print('Private login health verified. Existing password and Authenticator ready.');break
    except Exception:pass
    time.sleep(2)
else:raise SystemExit('Private login still unavailable. Inspect service logs. No password printed.')
