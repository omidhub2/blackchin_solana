#!/usr/bin/env python3
"""Prepare an independent Exchange DB and tenant-scoped core API credential."""
import hashlib,json,os,pwd,re,secrets,shutil,subprocess,sys,urllib.request
from pathlib import Path
from urllib.parse import quote,urlparse

def run(*args,**kw):
    kw.setdefault('cwd','/')
    return subprocess.run(args,check=True,text=True,**kw)
def sql(database,query):
    return run('runuser','-u','postgres','--','psql','-X','-v','ON_ERROR_STOP=1','-At','-d',database,input=query,capture_output=True).stdout.strip()
def env(path):
    values={}
    if Path(path).exists():
        for line in Path(path).read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                name,value=line.split('=',1);values[name.strip()]=value.strip().strip('"').strip("'")
    return values
def main():
    if os.geteuid()!=0:raise SystemExit('Run with sudo.')
    source=Path(sys.argv[1]).resolve(strict=True)
    if source.parent!=Path('/home/blackchin') or not re.fullmatch(r'customer-web-\d{8}-\d{6}',source.name):raise SystemExit('Unexpected source release.')
    # Copy source into a protected, readable runtime location. No wallet data is copied.
    release=Path('/opt/blackchin-exchange/releases')/source.name
    if not release.exists():
        release.mkdir(parents=True)
        for item in ['src','apps/walwel/server','apps/walwel/shared','services/exchange']:
            shutil.copytree(source/item,release/item)
        shutil.copy2(source/'package.json',release/'package.json')
        runtime=Path(run('systemctl','show','blackchin-api','-p','WorkingDirectory','--value',capture_output=True).stdout.strip()).resolve(strict=True)
        if not str(runtime).startswith('/opt/blackchin-production/releases/') or not (runtime/'node_modules').is_dir():raise SystemExit('Unexpected core dependency location.')
        shutil.copytree(runtime/'node_modules',release/'node_modules',symlinks=True)
    if subprocess.run(['id','-u','exchange-api'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin','exchange-api')
    account=pwd.getpwnam('exchange-api');directory=Path('/etc/blackchin-exchange');directory.mkdir(mode=0o750,exist_ok=True);os.chown(directory,0,account.pw_gid)
    file=directory/'api.json'
    if file.exists():config=json.loads(file.read_text())
    else:
        password=secrets.token_hex(32)
        config={'databaseUrl':'postgresql://exchange_api:'+password+'@127.0.0.1/blackchin_exchange','encryptionKey':secrets.token_hex(32),'recoveryPepper':secrets.token_hex(32),'origin':'https://91.239.211.189:9443','roots':{}}
        file.write_text(json.dumps(config));os.chmod(file,0o640);os.chown(file,0,account.pw_gid)
    parsed=urlparse(config['databaseUrl'])
    if parsed.path!='/blackchin_exchange' or parsed.username!='exchange_api':raise SystemExit('Exchange DB identity mismatch.')
    password=parsed.password
    if not re.fullmatch(r'[a-f0-9]{64}',password or ''):raise SystemExit('Unexpected database credential format.')
    if sql('postgres',"SELECT 1 FROM pg_roles WHERE rolname='exchange_owner'")!='1':sql('postgres','CREATE ROLE exchange_owner NOLOGIN;')
    if sql('postgres',"SELECT 1 FROM pg_roles WHERE rolname='exchange_api'")!='1':sql('postgres',"CREATE ROLE exchange_api LOGIN PASSWORD '"+password+"';")
    if sql('postgres',"SELECT 1 FROM pg_database WHERE datname='blackchin_exchange'")!='1':sql('postgres','CREATE DATABASE blackchin_exchange OWNER exchange_owner;')
    if sql('blackchin_exchange',"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")!='exchange_owner':raise SystemExit('Existing database has unexpected owner. No data imported.')
    sql('blackchin_exchange','REVOKE CONNECT ON DATABASE blackchin_exchange FROM PUBLIC; GRANT CONNECT ON DATABASE blackchin_exchange TO exchange_api; REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT ALL ON SCHEMA public TO exchange_owner;')
    history=sql('blackchin_exchange',"SELECT to_regclass('public.exchange_schema_migrations')")
    if not history:
        if sql('blackchin_exchange',"SELECT count(*) FROM pg_tables WHERE schemaname='public'")!='0':raise SystemExit('Non-empty unmanaged Exchange database. Stop without adopting it.')
        sql('blackchin_exchange','SET ROLE exchange_owner; CREATE TABLE exchange_schema_migrations(version text PRIMARY KEY,checksum text NOT NULL);')
    for version,name in [('accounts','apps/walwel/server/schema.sql'),('networks','apps/walwel/server/002_multichain.sql'),('children','services/exchange/children.sql'),('support_v1','services/exchange/support.sql')]:
        body=(release/name).read_text().replace('TO walwel_runtime','TO exchange_api')
        checksum=hashlib.sha256(body.encode()).hexdigest()
        existing=sql('blackchin_exchange',"SELECT checksum FROM exchange_schema_migrations WHERE version='"+version+"'")
        if existing and existing!=checksum:raise SystemExit('Exchange migration checksum mismatch.')
        if not existing:sql('blackchin_exchange',"BEGIN; SET ROLE exchange_owner; "+body+"\nINSERT INTO exchange_schema_migrations VALUES('"+version+"','"+checksum+"'); COMMIT;")
    sql('blackchin_exchange','GRANT USAGE ON SCHEMA public TO exchange_api; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO exchange_api; REVOKE ALL ON exchange_schema_migrations FROM exchange_api; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO exchange_api;')
    sql('blackchin_exchange','REVOKE DELETE ON exchange_support_tickets FROM exchange_api; REVOKE UPDATE,DELETE ON exchange_support_messages FROM exchange_api;')
    metadata=env('/etc/walwel/api.env')
    tenant=metadata.get('WALWEL_TENANT_ID')
    if not tenant or not re.fullmatch(r'[1-9][0-9]*',tenant):raise SystemExit('Existing tenant ID configuration missing.')
    if config.get('coreTenantId') and config['coreTenantId']!=tenant:raise SystemExit('Configured tenant changed; stop for review.')
    if not config.get('coreApiKey'):
        coreenv={}
        for path in ['/etc/blackchin-production/api.env','/etc/blackchin-production/api-remote.env','/etc/blackchin-production/local-core.env']:coreenv.update(env(path))
        database=urlparse(coreenv.get('DATABASE_URL','')).path.lstrip('/')
        if not re.fullmatch(r'[a-zA-Z0-9_]+',database):raise SystemExit('Core DB metadata unavailable.')
        bootstrap=run('runuser','-u','postgres','--','/usr/bin/node',str(release/'services/exchange/bootstrap-core.mjs'),input=json.dumps({'database':database,'tenantId':tenant}),capture_output=True)
        identity=json.loads(bootstrap.stdout)
        config.update(coreApiKey=identity['apiKey'],coreTenantId=tenant)
        roots=identity['solanaRoots']
        if len(roots)==1:config['roots']['solana-mainnet']=roots[0]['id']
        config['solanaRootChoices']=roots
        file.write_text(json.dumps(config));os.chmod(file,0o640);os.chown(file,0,account.pw_gid)
    def get(path):
        request=urllib.request.Request('http://127.0.0.1:3000/api/v1/tenant'+path,headers={'X-API-Key':config['coreApiKey']})
        with urllib.request.urlopen(request,timeout=15) as response:return json.load(response)
    if str(get('/identity').get('tenantId'))!=tenant:raise SystemExit('Core API tenant identity mismatch.')
    choices={}
    for network in ['bsc-mainnet','ethereum-mainnet','polygon-mainnet','tron-mainnet','ton-mainnet']:
        rows=[r for r in get('/networks/'+network+'/hd-wallets').get('items',[]) if r.get('status')=='active' and str(r.get('tenant_id'))==tenant and r.get('network_id')==network and r.get('kind','hd')!='hot' and int(r.get('next_index',0))>0]
        if len(rows)==1:config['roots'].setdefault(network,rows[0]['id'])
        elif len(rows)>1:choices[network]=[{'id':r['id'],'label':r.get('label')} for r in rows]
    file.write_text(json.dumps(config));os.chmod(file,0o640);os.chown(file,0,account.pw_gid)
    current=Path('/opt/blackchin-exchange/current');temporary=current.with_name('current.new')
    if temporary.is_symlink():temporary.unlink()
    temporary.symlink_to(release);temporary.replace(current)
    Path('/etc/systemd/system/blackchin-exchange-api.service').write_text('''[Unit]
Description=Independent Exchange accounts and core Child allocation
After=postgresql.service blackchin-api.service
[Service]
User=exchange-api
Group=exchange-api
WorkingDirectory=/opt/blackchin-exchange/current
Environment=EXCHANGE_CONFIG=/etc/blackchin-exchange/api.json
Environment=NODE_OPTIONS=--max-old-space-size=256
ExecStart=/usr/bin/node services/exchange/server.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
UMask=0077
[Install]
WantedBy=multi-user.target
''')
    run('systemctl','daemon-reload');run('systemctl','enable','--now','blackchin-exchange-api');run('systemctl','restart','blackchin-exchange-api')
    print('Independent Exchange DB and API prepared. Dedicated key uses existing tenant '+tenant+'. No HD or Child created; no payment submitted.')
    print('Configured existing roots: '+', '.join(sorted(config['roots'])))
    if len(config.get('solanaRootChoices',[]))>1:choices['solana-mainnet']=config['solanaRootChoices']
    if choices:
        (source/'root-choices.json').write_text(json.dumps(choices,indent=2))
        print('Multiple HD roots require selection. Public metadata saved to '+str(source/'root-choices.json'))
if __name__=='__main__':main()
