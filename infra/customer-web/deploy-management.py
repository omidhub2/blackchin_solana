#!/usr/bin/env python3
"""Independent staff origin, authentication database, API and UI. No customer identity imports."""
import argparse,fcntl,getpass,json,os,pwd,re,secrets,shutil,signal,subprocess,sys,time,urllib.request
from pathlib import Path
from urllib.parse import quote
from exchange_networks import sql
PHASE='preflight'
def phase(value):
 global PHASE
 PHASE=value
 print(json.dumps({'managementPhase':value}),flush=True)

def lock_owner(path):
 stat=path.stat()
 for line in Path('/proc/locks').read_text().splitlines():
  parts=line.split()
  if len(parts)<6 or parts[1]!='FLOCK' or parts[3]!='WRITE':continue
  try:major,minor,inode=parts[5].split(':')
  except ValueError:continue
  if (int(major,16),int(minor,16),int(inode))==(os.major(stat.st_dev),os.minor(stat.st_dev),stat.st_ino):return int(parts[4])
 return None

def acquire_deployment_lock(stream,source,resume=False):
 try:fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB);return
 except BlockingIOError:pass
 owner=lock_owner(Path(stream.name))
 if not resume:raise ValueError('Another installer holds the deployment lock'+(' (PID '+str(owner)+')' if owner else '')+'. Use its terminal; do not delete the lock file.')
 if not owner:raise ValueError('Lock owner could not be verified; no process interrupted.')
 process=Path('/proc')/str(owner)
 args=process.joinpath('cmdline').read_bytes().split(b'\0')
 expected=str(Path(source).resolve(strict=True)/'infra/customer-web/deploy-management.py').encode()
 if expected not in args or b'--activate' not in args:raise ValueError('A different installer holds the lock; no process interrupted.')
 if process.joinpath('task',str(owner),'children').read_text().strip():raise ValueError('Installer has an active child process; leave it running.')
 call=process.joinpath('syscall').read_text().split()
 # Linux x86_64 read(2): only interrupt an installer blocked on terminal input.
 if not call or call[0]!='0':raise ValueError('Installer is not verified as waiting for terminal input; use its terminal.')
 fd=int(call[1],0);terminal=os.readlink(process/'fd'/str(fd))
 if terminal!='/dev/tty' and not re.fullmatch(r'/dev/pts/\d+',terminal):raise ValueError('Installer is not reading from a terminal; no process interrupted.')
 # pidfd prevents accidentally signalling an unrelated process after PID reuse.
 pidfd=os.pidfd_open(owner)
 try:
  if lock_owner(Path(stream.name))!=owner or process.joinpath('cmdline').read_bytes().split(b'\0')!=args:raise ValueError('Installer changed during verification; no process interrupted.')
  signal.pidfd_send_signal(pidfd,signal.SIGINT)
 finally:os.close(pidfd)
 for _ in range(40):
  try:fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB);print('Previous installer terminal wait cancelled. Deployment lock acquired; prepared data preserved.');return
  except BlockingIOError:time.sleep(.25)
 raise ValueError('Previous installer did not release its lock. No force-kill performed.')

def diagnostic():
 report={'configurationExists':Path('/etc/blackchin-management/api.json').is_file()}
 report['storage']={}
 for database in ['blackchin_management','blackchin_exchange']:
  exists=sql('postgres',"SELECT count(*) FROM pg_database WHERE datname='"+database+"'")=='1'
  if not exists:report['storage'][database]={'exists':False};continue
  names=['walwel_users','management_staff'] if database=='blackchin_management' else ['exchange_admin_audit','exchange_verifications','exchange_referral_rules','exchange_referrals','exchange_commissions']
  report['storage'][database]={'exists':True,'tables':{name:sql(database,"SELECT to_regclass('public."+name+"') IS NOT NULL")=='t' for name in names}}
  if database=='blackchin_management' and report['storage'][database]['tables']['walwel_users']:report['staffIdentityCount']=int(sql(database,'SELECT count(*) FROM walwel_users'))
 print(json.dumps(report))
 print('Read-only diagnostic complete. No password, MFA, key or customer data printed; no service or data changed.')

def safe_failure(error):
 result={'phase':PHASE,'errorType':type(error).__name__}
 if isinstance(error,OSError):result['errno']=error.errno
 if isinstance(error,subprocess.CalledProcessError):
  result['exitCode']=error.returncode
  result['program']=Path(error.cmd[0]).name if isinstance(error.cmd,(list,tuple)) else 'command'
  message=(error.stderr or '').lower()
  for needle,label in [('generation expression is not immutable','POSTGRES_GENERATED_EXPRESSION'),('permission denied','PERMISSION_DENIED'),('already exists','OBJECT_ALREADY_EXISTS'),('syntax error','SQL_SYNTAX_ERROR'),('does not exist','OBJECT_MISSING'),('not-null constraint','NOT_NULL_CONSTRAINT'),('no space left','DISK_FULL')]:
   if needle in message:result['category']=label;break
  for line in (error.stderr or '').splitlines():
   try:detail=json.loads(line)
   except (ValueError,TypeError):continue
   if not isinstance(detail,dict):continue
   if detail.get('enrollmentPhase') in ['connection','schema_check','input','lookup','password_hash','begin','insert_identity','insert_role','commit']:
    result['enrollmentPhase']=detail['enrollmentPhase']
    if re.fullmatch(r'[A-Z0-9_]{2,64}',str(detail.get('errorCode',''))):result['errorCode']=detail['errorCode']
 return json.dumps(result)

def run(*args,**kw):return subprocess.run(args,check=True,text=True,capture_output=True,**kw)
def write(path,value,uid=0,gid=0,mode=0o600):
 path.parent.mkdir(parents=True,exist_ok=True);temp=path.with_name(path.name+'.new-'+str(os.getpid()))
 fd=os.open(temp,os.O_CREAT|os.O_EXCL|os.O_WRONLY,mode)
 with os.fdopen(fd,'w') as f:f.write(value)
 os.chown(temp,uid,gid);os.chmod(temp,mode);temp.replace(path)

def main():
 p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('--admin-email',required=True);p.add_argument('--activate',action='store_true');p.add_argument('--diagnose',action='store_true');p.add_argument('--resume-waiting',action='store_true');a=p.parse_args()
 if os.geteuid()!=0:raise ValueError('Run with sudo.')
 if a.diagnose:diagnostic();return
 source=Path(a.source).resolve(strict=True)
 if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise ValueError('Unexpected staging source.')
 phase('deployment_lock')
 lock=open('/run/lock/blackchin-exchange-networks.lock','a');acquire_deployment_lock(lock,source,a.resume_waiting and a.activate)
 if not(source/'apps/management-web/.next/BUILD_ID').is_file():raise ValueError('Build independent management UI first.')
 if not(source/'apps/exchange-web/.next/BUILD_ID').is_file():raise ValueError('Build Exchange update first.')
 email=a.admin_email.strip().lower()
 if len(email)>254 or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',email):raise ValueError('Invalid staff email.')
 # Read only the certificate paths from already-installed TLS configuration.
 certificate=None;key=None
 for path in Path('/etc/nginx/sites-enabled').iterdir():
  if not path.is_file():continue
  text=path.read_text();c=re.search(r'^\s*ssl_certificate\s+([^;]+);',text,re.M);k=re.search(r'^\s*ssl_certificate_key\s+([^;]+);',text,re.M)
  if c and k:certificate=c[1].strip();key=k[1].strip();break
 if not certificate or not key:raise ValueError('Existing TLS paths not found.')
 customer=json.loads(Path('/etc/blackchin-exchange/api.json').read_text())
 print('Independent management deployment prepared: HTTPS 9444, API 3162, UI 3120; customer identities will not be copied.')
 if not a.activate:print('Check complete. Add --activate. A new independent staff password is entered only on the VPS.');return
 account='walwel-management'
 phase('service_identity')
 try:identity=pwd.getpwnam(account)
 except KeyError:run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin',account);identity=pwd.getpwnam(account)
 configPath=Path('/etc/blackchin-management/api.json')
 phase('staff_storage')
 if configPath.exists():config=json.loads(configPath.read_text())
 else:
  password=secrets.token_hex(32)
  if sql('postgres',"SELECT count(*) FROM pg_roles WHERE rolname='management_auth'")!='0' or sql('postgres',"SELECT count(*) FROM pg_database WHERE datname='blackchin_management'")!='0':raise ValueError('Existing independent staff storage needs inspection. Credentials not overwritten.')
  sql('postgres',"CREATE ROLE management_auth LOGIN PASSWORD '"+password+"' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;")
  sql('postgres','CREATE DATABASE blackchin_management;')
  sql('blackchin_management',(source/'apps/walwel/server/schema.sql').read_text()+"\nREVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT CONNECT ON DATABASE blackchin_management TO management_auth; GRANT USAGE ON SCHEMA public TO management_auth; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO management_auth; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO management_auth;")
  sql('blackchin_management',"CREATE TABLE management_staff(user_id uuid PRIMARY KEY REFERENCES walwel_users(id),role text NOT NULL CHECK(role IN('administrator','support','auditor')),active boolean NOT NULL DEFAULT true); REVOKE ALL ON management_staff FROM PUBLIC; GRANT SELECT ON management_staff TO management_auth;")
  config={'databaseUrl':'postgresql://management_auth:'+quote(password,safe='')+'@127.0.0.1/blackchin_management','encryptionKey':secrets.token_hex(32),'recoveryPepper':secrets.token_hex(32),'origin':'https://91.239.211.189:9444'}
 config['customer']=customer;write(configPath,json.dumps(config),0,identity.pw_gid,0o640)
 phase('runtime_prepare')
 stamp=time.strftime('%Y%m%d-%H%M%S');base=Path('/opt/blackchin-management/releases')/stamp
 old=Path('/opt/blackchin-exchange/current').resolve(strict=True);backend=base/'runtime';shutil.copytree(old,backend,symlinks=True)
 for name in ['services/exchange/server.mjs','services/exchange/admin.mjs','services/exchange/management-server.mjs','services/exchange/management-reports.mjs','services/exchange/enroll-management.mjs','apps/walwel/server/app.mjs']:shutil.copy2(source/name,backend/name)
 phase('exchange_admin_schema');sql('blackchin_exchange',(source/'services/exchange/admin.sql').read_text())
 phase('management_schema');sql('blackchin_exchange',(source/'services/exchange/management.sql').read_text())
 literal="convert_from(decode('"+email.encode().hex()+"','hex'),'UTF8')"
 phase('staff_enrollment')
 if sql('blackchin_management','SELECT count(*) FROM walwel_users WHERE email='+literal)=='0':
  phase('enrollment_preflight')
  run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/node',str(backend/'services/exchange/enroll-management.mjs'),'--check',cwd='/')
  phase('staff_password')
  first=getpass.getpass('New independent MANAGEMENT password (hidden, min 12 characters): ')
  second=getpass.getpass('Repeat MANAGEMENT password (hidden): ')
  if first!=second or len(first)<12 or len(first)>256:raise ValueError('Password confirmation failed; preserved prepared databases. Retry deployment.')
  phase('staff_enrollment')
  run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/node',str(backend/'services/exchange/enroll-management.mjs'),input=json.dumps({'email':email,'password':first}),cwd='/')
 phase('frontend_prepare')
 ui=base/'ui';ui.mkdir();shutil.copytree(source/'apps/management-web/.next',ui/'.next',ignore=shutil.ignore_patterns('cache'))
 for name in ['package.json','next.config.mjs']:shutil.copy2(source/'apps/management-web'/name,ui/name)
 currentUi=Path(run('systemctl','show','walwel-exchange','-p','WorkingDirectory','--value').stdout.strip())
 deps=(currentUi/'node_modules').resolve(strict=True)
 if not deps.is_relative_to('/opt/walwel-customer-web'):raise ValueError('Unexpected installed frontend dependencies.')
 (ui/'node_modules').symlink_to(deps);(ui/'.next/cache').mkdir(parents=True);run('chown','-R',account+':'+account,str(ui/'.next/cache'))
 apiUnit='blackchin-management-api';webUnit='blackchin-management-web'
 nginx=Path('/etc/nginx/conf.d/blackchin-management.conf');oldNginx=nginx.read_text() if nginx.exists() else None
 oldUnits={name:(Path('/etc/systemd/system')/(name+'.service')).read_text() if (Path('/etc/systemd/system')/(name+'.service')).exists() else None for name in [apiUnit,webUnit]}
 def service(name,cwd,command):
  write(Path('/etc/systemd/system')/(name+'.service'),'[Unit]\nAfter=network-online.target postgresql.service\n[Service]\nUser='+account+'\nGroup='+account+'\nWorkingDirectory='+str(cwd)+'\nExecStart='+command+'\nRestart=on-failure\nEnvironment=NODE_ENV=production\nEnvironment=NODE_OPTIONS=--max-old-space-size=512\nNoNewPrivileges=true\nPrivateTmp=true\nProtectSystem=strict\nProtectHome=true\nUMask=0077\nLimitCORE=0\n'+('ReadWritePaths='+str(ui/'.next/cache')+'\n' if name==webUnit else '')+'[Install]\nWantedBy=multi-user.target\n',mode=0o644)
 try:
  phase('independent_service_activation')
  service(apiUnit,backend,'/usr/bin/node services/exchange/management-server.mjs');service(webUnit,ui,'/usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3120')
  write(nginx,'server {\nlisten 9444 ssl;\nserver_name 91.239.211.189;\nssl_certificate '+certificate+';\nssl_certificate_key '+key+';\nclient_max_body_size 2m;\nadd_header X-Content-Type-Options nosniff always;\nadd_header X-Frame-Options DENY always;\nadd_header Referrer-Policy no-referrer always;\nlocation /api/management/ { proxy_pass http://127.0.0.1:3162; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; proxy_read_timeout 100s; }\nlocation / { proxy_pass http://127.0.0.1:3120; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; }\n}\n',mode=0o644)
  run('nginx','-t');run('systemctl','daemon-reload');run('systemctl','restart',apiUnit,webUnit)
  ready=False
  for _ in range(40):
   try:
    with urllib.request.urlopen('http://127.0.0.1:3162/api/management/health',timeout=5) as r:
     if json.load(r).get('ok'):ready=True;break
   except Exception:pass
   time.sleep(1)
  if not ready:raise ValueError('Independent management readiness failed.')
  run('systemctl','reload','nginx')
  if shutil.which('ufw') and 'Status: active' in run('ufw','status').stdout:run('ufw','allow','9444/tcp')
  run('systemctl','enable',apiUnit,webUnit)
 except Exception:
  for name,content in oldUnits.items():
   path=Path('/etc/systemd/system')/(name+'.service')
   if content is not None:write(path,content,mode=0o644)
   else:subprocess.run(['systemctl','stop',name],capture_output=True)
  if oldNginx is not None:write(nginx,oldNginx,mode=0o644)
  else:nginx.rename(nginx.with_suffix('.failed-'+stamp))
  run('systemctl','daemon-reload');run('nginx','-t');run('systemctl','reload','nginx');raise
 # Remove embedded administration endpoints while retaining customer KYC.
 priorLink=Path('/opt/blackchin-exchange/current')
 def pointCustomer(path):
  replacement=priorLink.with_name('current.management-new');replacement.symlink_to(path);replacement.replace(priorLink)
 try:
  phase('customer_route_handoff')
  pointCustomer(backend);run('systemctl','restart','blackchin-exchange-api')
  customerReady=False
  for _ in range(35):
   try:
    with urllib.request.urlopen('http://127.0.0.1:3152/api/exchange/health',timeout=5) as r:
     if json.load(r).get('ok'):customerReady=True;break
   except Exception:pass
   time.sleep(1)
  if not customerReady:raise ValueError('Customer API readiness failed.')
  run('python3',str(source/'infra/customer-web/update-overview.py'),str(source))
 except Exception:
  pointCustomer(old);run('systemctl','restart','blackchin-exchange-api')
  raise ValueError('Independent management started; customer API update failed and its prior runtime was restored. Inspect before retrying.') from None
 print('Independent management active: https://91.239.211.189:9444 . Staff has its own password and Authenticator. Embedded Exchange admin routes removed. No customer, wallet, key, balance or payment modified.')
if __name__=='__main__':
 try:main()
 except ValueError as e:raise SystemExit(str(e)) from None
 except Exception as error:raise SystemExit('Independent management deployment stopped: '+safe_failure(error)+'. Prepared credentials/data retained; no private output printed.') from None
