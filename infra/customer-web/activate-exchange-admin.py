#!/usr/bin/env python3
"""Install only Exchange administration. Requires an existing MFA-enrolled Exchange account."""
import argparse,fcntl,json,os,re,shutil,subprocess,time,urllib.request
from pathlib import Path
from exchange_networks import sql

def main():
 raise ValueError("Embedded Exchange administration retired. Use deploy-management.py for independent staff login.")
 p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('--admin-email',required=True);p.add_argument('--activate',action='store_true');a=p.parse_args()
 if os.geteuid()!=0:raise ValueError('Run with sudo.')
 lock=open('/run/lock/blackchin-exchange-networks.lock','a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 source=Path(a.source).resolve(strict=True)
 if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise ValueError('Unexpected staging path.')
 if not (source/'apps/exchange-web/.next/BUILD_ID').is_file():raise ValueError('Build staged Exchange first.')
 email=a.admin_email.strip().lower()
 if len(email)>254 or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',email):raise ValueError('Invalid email.')
 literal="convert_from(decode('"+email.encode().hex()+"','hex'),'UTF8')"
 rows=json.loads(sql('blackchin_exchange',"SELECT coalesce(json_agg(row_to_json(u)), '[]'::json) FROM (SELECT id,status FROM walwel_users WHERE lower(email)="+literal+") u"))
 if len(rows)!=1 or rows[0]['status']!='active':raise ValueError('Existing Exchange account with enrolled Authenticator required. No Wallet identity imported.')
 user=rows[0]['id']
 if not re.fullmatch(r'[0-9a-f-]{36}',user):raise ValueError('Unexpected account ID.')
 print('Existing Exchange administrator account and MFA enrollment verified. No secret printed.')
 if not a.activate:print('Check completed. Use --activate to install Exchange administration.');return
 backend=Path('/opt/blackchin-exchange/current');previous=backend.resolve(strict=True)
 if previous.parent!=Path('/opt/blackchin-exchange/releases'):raise ValueError('Unexpected backend runtime.')
 stamp=time.strftime('admin-%Y%m%d-%H%M%S');target=previous.parent/stamp
 shutil.copytree(previous,target,symlinks=True)
 for name in ['services/exchange/server.mjs','services/exchange/admin.mjs','apps/walwel/server/app.mjs']:shutil.copy2(source/name,target/name)
 # Additive schema only; existing account, custody and financial tables retained.
 sql('blackchin_exchange',(source/'services/exchange/admin.sql').read_text())
 sql('blackchin_exchange',"BEGIN; INSERT INTO exchange_admins(user_id,role) VALUES('"+user+"','administrator') ON CONFLICT(user_id) DO NOTHING; INSERT INTO exchange_admin_audit(actor_id,event,target) VALUES('"+user+"','admin.enrolled.by-root','"+user+"'); COMMIT;")
 if sql('blackchin_exchange',"SELECT role FROM exchange_admins WHERE user_id='"+user+"' AND active=true")!='administrator':raise ValueError('Existing staff role differs. No role was overwritten; review existing membership.')
 def point(path):
  link=backend.with_name('current.admin-new');link.symlink_to(path);link.replace(backend)
 try:
  point(target);subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True)
  ready=False
  for _ in range(35):
   try:
    with urllib.request.urlopen('http://127.0.0.1:3152/api/exchange/health',timeout=5) as r:
     if json.load(r).get('ok'):ready=True;break
   except Exception:pass
   time.sleep(1)
  if not ready:raise ValueError('Exchange API readiness failed.')
  subprocess.run(['python3',str(source/'infra/customer-web/update-overview.py'),str(source)],check=True)
 except Exception:
  point(previous);subprocess.run(['systemctl','restart','blackchin-exchange-api'],check=True);raise
 print('Exchange administration active at /exchange/admin. Existing customer MFA required. Core, Wallet, keys and balances unchanged.')
if __name__=='__main__':
 try:main()
 except ValueError as e:raise SystemExit(str(e)) from None
 except Exception:raise SystemExit('Exchange admin installation stopped. No private output printed.') from None
