#!/usr/bin/env python3
"""Activate the operator-approved fresh local core database."""
import json
import os
import pwd
import secrets
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

DB='blackchin_core_local'
BASE=Path('/etc/blackchin-production')
READER=Path('/etc/blackchin-authority-review/dashboard-database.json')
DROP=Path('/etc/systemd/system/blackchin-api.service.d/zzzzzzzz-local-core.conf')

def run(*args,**kwargs):
    return subprocess.run(args,check=True,text=True,**kwargs)

def sql(db,statement):
    return run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d',db,input=statement,capture_output=True).stdout.strip()

def write(path,data,mode=0o600,uid=0,gid=0):
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary=path.with_name(path.name+'.local-core-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,mode)
    with os.fdopen(fd,'w') as stream:
        stream.write(data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,uid,gid);os.chmod(temporary,mode);temporary.replace(path)

def main():
    if os.geteuid()!=0:raise RuntimeError('Run with sudo.')
    if DROP.exists():raise RuntimeError('Local core override already exists. Inspect current readiness before repeating.')
    release=Path(run('/usr/bin/systemctl','show','blackchin-api','-p','WorkingDirectory','--value',capture_output=True).stdout.strip()).resolve(strict=True)
    if release.parent!=Path('/opt/blackchin-production/releases'):raise RuntimeError('Unexpected running release.')
    if sql(DB,'SELECT count(*) FROM schema_migrations;')!='30':raise RuntimeError('Expected the prepared 30-migration database.')
    if sql(DB,'SELECT count(*) FROM wallet_accounts;')!='0':raise RuntimeError('Expected empty wallet accounts before fresh activation.')
    backup=Path('/var/backups/blackchin')/('local-core-'+time.strftime('%Y%m%dT%H%M%SZ'))
    backup.mkdir(mode=0o700)
    hosts=Path('/etc/hosts');old_hosts=hosts.read_text();old_reader=READER.read_text();reader_stat=READER.stat()
    write(backup/'hosts',old_hosts);write(backup/'dashboard-database.json',old_reader)
    cert=Path('/etc/ssl/certs/ssl-cert-snakeoil.pem')
    info=run('/usr/bin/openssl','x509','-in',str(cert),'-noout','-ext','subjectAltName',capture_output=True).stdout
    import re
    match=re.search(r'DNS:([a-zA-Z0-9.-]+)',info)
    if not match:raise RuntimeError('PostgreSQL certificate DNS name required.')
    host=match[1]
    roles={'DATABASE_URL':'blackchin_local_control','TENANT_DATABASE_URL':'blackchin_local_tenant','DEPOSIT_WORKER_DATABASE_URL':'blackchin_local_deposit','READER':'blackchin_dashboard_review_reader'}
    passwords={key:secrets.token_hex(32) for key in roles}
    for key,role in roles.items():
        exists=sql('postgres',"SELECT 1 FROM pg_roles WHERE rolname='"+role+"';")
        if exists and key!='READER':raise RuntimeError('Prepared runtime role exists. Inspect before reusing.')
        if not exists:sql('postgres','CREATE ROLE '+role+';')
        flags='BYPASSRLS' if key in ['DATABASE_URL','DEPOSIT_WORKER_DATABASE_URL'] else 'NOBYPASSRLS'
        sql('postgres','ALTER ROLE '+role+' LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION '+flags+" PASSWORD '"+passwords[key]+"';")
        sql(DB,'GRANT CONNECT ON DATABASE '+DB+' TO '+role+';')
    sql(DB,'GRANT blackchin_tenant_runtime TO blackchin_local_tenant; GRANT blackchin_deposit_worker_runtime TO blackchin_local_deposit;')
    grants=release/'infra/vps/mainnet-application-grants.sql'
    run('/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-v','ON_ERROR_STOP=1','-v','control_login=blackchin_local_control','-d',DB,'-f',str(grants),capture_output=True)
    # Copy only public administrator status. Passwords and MFA remain in their private database.
    users=json.loads(sql('blackchin_authority_mainnet',"SELECT coalesce(json_agg(r),'[]') FROM (SELECT id,email,display_name,role FROM dashboard_identity_users ORDER BY id) r"))
    if len([u for u in users if u['role']=='admin'])<2:raise RuntimeError('Expected existing private administrator enrollments.')
    quote=lambda value:"'"+str(value).replace("'","''")+"'"
    for user in users:
        if not re.fullmatch(r'[1-9][0-9]*',user['id']):raise RuntimeError('Unexpected private identity ID.')
        sql(DB,"INSERT INTO dashboard_users(id,email,display_name,role,status,password_hash,totp_envelope) VALUES("+user['id']+','+','.join(quote(user[k]) for k in ['email','display_name','role'])+",'active','unified-identity-managed','{\"provider\":\"unified-identity\"}'::jsonb) ON CONFLICT(id) DO NOTHING;")
    sql(DB,"SELECT setval(pg_get_serial_sequence('dashboard_users','id'),(SELECT max(id) FROM dashboard_users));")
    # Reserve old serial ranges to avoid reusing custody IDs after the fresh start.
    for table in ['hd_wallets','wallet_accounts','wallets']:
        sql(DB,"SELECT setval(pg_get_serial_sequence('"+table+"','id'),1000000000,false);")
    ca=BASE/'local-core-ca.pem';write(ca,cert.read_text(),0o644)
    urls={key:'postgresql://'+role+':'+passwords[key]+'@'+host+':5432/'+DB+'?sslmode=verify-full&sslrootcert='+str(cert) for key,role in roles.items()}
    write(backup/'runtime-credentials.json',json.dumps(urls))
    # Use the certificate DNS identity over loopback, with the certificate pinned as CA.
    write(hosts,'127.0.0.1 '+host+' # blackchin-local-core\n'+old_hosts,0o644)
    env=BASE/'local-core.env';write(env,'\n'.join(k+'='+urls[k] for k in roles if k!='READER')+'\n',0o640,0,pwd.getpwnam('blackchin').pw_gid)
    code="""import pg from 'pg';
const {assertApplicationRuntimeRole}=await import('./src/infrastructure/security/application-runtime-role.js');
const {assertTenantRuntimeRole}=await import('./src/infrastructure/security/tenant-context.js');
const {assertDepositWorkerRuntimeRole}=await import('./src/infrastructure/security/deposit-worker-role.js');
for(const [key,check] of [['DATABASE_URL',assertApplicationRuntimeRole],['TENANT_DATABASE_URL',assertTenantRuntimeRole],['DEPOSIT_WORKER_DATABASE_URL',assertDepositWorkerRuntimeRole]]){
 const p=new pg.Pool({connectionString:process.env[key],connectionTimeoutMillis:5000});try{await check(p);console.log(key+' local privileges verified');}finally{await p.end();}
}
"""
    try:
        run('/usr/bin/node','--env-file='+str(env),'--input-type=module','-e',code,cwd=release)
        run('/usr/bin/systemctl','stop','blackchin-api','blackchin-dashboard-authority-review',timeout=90)
        write(READER,json.dumps({'connectionString':urls['READER']})+'\n',reader_stat.st_mode&0o777,reader_stat.st_uid,reader_stat.st_gid)
        write(DROP,'[Service]\nEnvironmentFile='+str(env)+'\n',0o644)
        run('/usr/bin/systemctl','daemon-reload')
        run('/usr/bin/systemctl','start','blackchin-dashboard-authority-review','blackchin-api',timeout=90)
        for attempt in range(45):
            try:
                with urllib.request.urlopen('http://127.0.0.1:3000/health/ready',timeout=5) as response:
                    if json.load(response).get('ready'):
                        request=urllib.request.Request('http://127.0.0.1:3002/internal/health',data=b'{}',headers={'Authorization':'Bearer '+(BASE/'session-read.token').read_text().strip(),'Content-Type':'application/json'})
                        with urllib.request.urlopen(request,timeout=5) as identity_response:
                            if not json.load(identity_response).get('ready'):raise RuntimeError('Private identity is not ready')
                        print('Local core database active. API readiness verified. Sign in with existing dashboard password and Authenticator.');return
            except Exception:pass
            time.sleep(2)
        raise RuntimeError('API readiness deadline exceeded; inspect service diagnostics.')
    except BaseException:
        write(READER,old_reader,reader_stat.st_mode&0o777,reader_stat.st_uid,reader_stat.st_gid)
        DROP.unlink(missing_ok=True);write(hosts,old_hosts,0o644)
        run('/usr/bin/systemctl','daemon-reload')
        run('/usr/bin/systemctl','restart','blackchin-dashboard-authority-review','blackchin-api',timeout=90)
        print('Previous connection configuration restored. Local schema and protected backup retained.')
        raise

if __name__=='__main__':
    try:main()
    except subprocess.CalledProcessError:raise SystemExit('Local activation stopped by a command check. No private command output printed.') from None
    except Exception as error:raise SystemExit('Local activation stopped: '+str(error)) from None
