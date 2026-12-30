"""Protected network metadata inspection. Never returns credentials or custody material."""
import ipaddress,json,os,re,shutil,socket,subprocess,urllib.request
from pathlib import Path
from urllib.parse import urlparse,quote

NETWORKS=('bsc-mainnet','ethereum-mainnet','polygon-mainnet','solana-mainnet','tron-mainnet','ton-mainnet')

def sql_json(output):
    # PostgreSQL json_agg can place physical newlines between composite rows.
    # Parse the complete result, never just its first or penultimate line.
    payload='\n'.join(line for line in output.splitlines() if line.strip() not in ('BEGIN','ROLLBACK','COMMIT'))
    try:return json.loads(payload)
    except json.JSONDecodeError:raise ValueError('Database metadata JSON was invalid. No metadata or credentials printed.') from None
def owner_root_selection(report,rows,explicit=None):
    """Select only public root metadata for the operator-specified Wallet owner."""
    explicit=explicit or {};selected={}
    for item in report['networks']:
        name=item['networkId']
        choices={str(row['coreRootId']):row for row in rows if
            ('solana-mainnet' if row['network']=='mainnet-beta' else row['network'])==name and row.get('hasChild0')}
        if name in explicit:
            if explicit[name] not in choices:raise ValueError(name+': selected root does not belong to the specified Wallet owner.')
            root=explicit[name]
        elif len(choices)==1:root=next(iter(choices))
        elif item.get('configuredRoot') in choices:root=item['configuredRoot']
        else:
            safe=[{'id':key,'label':value.get('label','')} for key,value in choices.items()]
            raise ValueError(name+': expected one active HD with Child 0 for this Wallet owner; existing choices='+json.dumps(safe,ensure_ascii=False))
        if not any(row['id']==root for row in item['choices']):raise ValueError(name+': Wallet root is not an active eligible HD of the configured core tenant.')
        selected[name]=root
    if any(name not in NETWORKS for name in explicit):raise ValueError('Unknown root override network.')
    return selected

def wallet_owner_roots(config,report,email,explicit=None):
    # Email is an operator-supplied selector at setup time, never a login bridge.
    email=email.strip().lower()
    if len(email)>254 or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',email):raise ValueError('Invalid Wallet owner email.')
    values={}
    for line in Path('/etc/walwel/api.env').read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#') or '=' not in line:continue
        key,value=line.split('=',1);key=key.strip()
        if key in ('WALWEL_TENANT_ID','WALWEL_DATABASE_URL'):
            if key in values:raise ValueError('Duplicate protected Wallet identity setting.')
            values[key]=value.strip().strip('"').strip("'")
    if str(values.get('WALWEL_TENANT_ID'))!=str(config['coreTenantId']):raise ValueError('Wallet and Exchange core tenants do not match.')
    url=urlparse(values.get('WALWEL_DATABASE_URL',''))
    if url.hostname not in ('127.0.0.1','localhost') or url.path!='/walwel':raise ValueError('Expected the existing local Wallet database.')
    literal="convert_from(decode('"+email.encode().hex()+"','hex'),'UTF8')"
    raw=sql('walwel',"""BEGIN READ ONLY; SELECT json_build_object(
      'users',(SELECT coalesce(json_agg(json_build_object('id',u.id,'status',u.status)),'[]'::json)
        FROM walwel_users u WHERE lower(u.email)=lower("""+literal+""")),
      'roots',(SELECT coalesce(json_agg(r),'[]'::json) FROM (
        SELECT r.network,r.core_hd_id::text AS "coreRootId",r.label,
        EXISTS(SELECT 1 FROM walwel_accounts a WHERE a.root_id=r.id AND a.user_id=u.id AND a.account_index=0 AND a.kind='hd_child') AS "hasChild0",
        (SELECT a.public_key FROM walwel_accounts a WHERE a.root_id=r.id AND a.user_id=u.id AND a.account_index=0 AND a.kind='hd_child') AS "child0Address"
        FROM walwel_roots r JOIN walwel_users u ON u.id=r.user_id
        WHERE lower(u.email)=lower("""+literal+""") AND r.state='active' AND r.core_hd_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM walwel_accounts a WHERE a.root_id=r.id AND a.kind='hot')
      )r)); ROLLBACK;""")
    data=sql_json(raw)
    if len(data['users'])!=1 or data['users'][0]['status']!='active':raise ValueError('The specified Wallet account was not found uniquely or is not active.')
    selected=owner_root_selection(report,data['roots'],explicit)
    for name,root in selected.items():
        local=next(row for row in data['roots'] if str(row['coreRootId'])==root and ('solana-mainnet' if row['network']=='mainnet-beta' else row['network'])==name)
        if name=='solana-mainnet':
            child=get(config,'/hd-wallets/'+quote(root,safe='')+'/accounts/0')
            if str(child.get('hdWalletId'))!=root or child.get('network')!='mainnet-beta' or child.get('status')!='active':raise ValueError('Solana Child 0 identity mismatch.')
            address=child.get('publicKey')
        else:
            children=get(config,'/networks/'+name+'/accounts?rootId='+quote(root,safe='')).get('items',[])
            child=next((row for row in children if row.get('root_id')==root and str(row.get('account_index'))=='0'),None)
            if not child or child.get('network_id')!=name or str(child.get('tenant_id'))!=str(config['coreTenantId']) or child.get('status')!='active':raise ValueError(name+': Child 0 identity mismatch.')
            address=child.get('address')
        local_address=local['child0Address']
        if not isinstance(address,str) or not isinstance(local_address,str):raise ValueError(name+': Child 0 address is missing.')
        if name in ('bsc-mainnet','ethereum-mainnet','polygon-mainnet') or (name=='ton-mainnet' and re.fullmatch(r'-?\d+:[0-9a-fA-F]{64}',address) and re.fullmatch(r'-?\d+:[0-9a-fA-F]{64}',local_address)):
            address=address.lower();local_address=local_address.lower()
        if address!=local_address:raise ValueError(name+': Wallet and core Child 0 addresses do not match.')
    return selected

def permit_unused_owner_mappings(report,selected):
    """Never silently switch the HD used by an existing Exchange customer address."""
    for item in report['networks']:
        name=item['networkId'];existing=item['configuredRoot']
        if existing and existing!=selected[name]:
            network_hex=name.encode().hex()
            count=sql('blackchin_exchange',"SELECT (SELECT count(*) FROM exchange_child_accounts WHERE network_id=convert_from(decode('"+network_hex+"','hex'),'UTF8'))+(SELECT count(*) FROM exchange_child_requests WHERE network_id=convert_from(decode('"+network_hex+"','hex'),'UTF8'));")
            if count!='0':raise ValueError(name+': existing Exchange customer addresses or requests use a different HD. They were preserved; review is required before changing that mapping.')
            item['configuredRoot']=None;item['configuredRootValid']=False

def plan_roots(report,overrides=None):
    overrides=overrides or {}
    if len(report['networks'])!=len(NETWORKS) or {item['networkId'] for item in report['networks']}!=set(NETWORKS):raise ValueError('Incomplete network inspection.')
    if any(name not in NETWORKS for name in overrides):raise ValueError('Unknown root override network.')
    selected={};unresolved=[]
    for item in report['networks']:
        name=item['networkId'];existing=item['configuredRoot'];choices=item['choices']
        if not item['ready']:raise ValueError(name+': core network is not ready.')
        if existing:
            if not item['configuredRootValid']:raise ValueError(name+': existing root is not valid; it will not be replaced automatically.')
            if name in overrides and overrides[name]!=existing:raise ValueError(name+': changing an existing root is not supported by this connector.')
            selected[name]=existing
        elif name in overrides:
            if not any(row['id']==overrides[name] for row in choices):raise ValueError(name+': selected root is not an eligible tenant HD.')
            selected[name]=overrides[name]
        elif len(choices)==1:selected[name]=choices[0]['id']
        else:unresolved.append({'networkId':name,'choices':choices})
    return selected,unresolved
def sql(database,query):
    if not re.fullmatch(r'[a-zA-Z0-9_]+',database):raise ValueError('Unexpected database name.')
    result=subprocess.run([shutil.which('runuser') or '/usr/sbin/runuser','-u','postgres','--','psql','-X','-q','-v','ON_ERROR_STOP=1','-At','-d',database],input=query,text=True,capture_output=True,check=True,cwd='/')
    return result.stdout.strip()
def local_database_name(connection):
    """Accept certificate DNS names only when every resolved address is loopback."""
    try:
        url=urlparse(connection)
        database=url.path.lstrip('/')
        if url.scheme not in ('postgres','postgresql') or not url.hostname or url.port not in (None,5432) or not re.fullmatch(r'[a-zA-Z0-9_]+',database):raise ValueError()
        addresses=socket.getaddrinfo(url.hostname,5432,type=socket.SOCK_STREAM)
        if not addresses or not all(ipaddress.ip_address(row[4][0]).is_loopback for row in addresses):raise ValueError()
    except (ValueError,OSError):
        raise ValueError('Running local core database identity is unavailable.') from None
    return database

def core_database():
    pid=subprocess.run(['systemctl','show','blackchin-api','-p','MainPID','--value'],text=True,capture_output=True,check=True).stdout.strip()
    if not pid.isdigit() or int(pid)<2:raise ValueError('Core API is not running.')
    values=dict(item.split(b'=',1) for item in Path('/proc/'+pid+'/environ').read_bytes().split(b'\0') if b'=' in item)
    return local_database_name(values.get(b'DATABASE_URL',b'').decode())
def load_config():
    if os.geteuid()!=0:raise ValueError('Run with sudo to read protected Exchange configuration.')
    config=json.loads(Path('/etc/blackchin-exchange/api.json').read_text())
    if not re.fullmatch(r'[1-9][0-9]*',str(config.get('coreTenantId',''))) or not config.get('coreApiKey'):raise ValueError('Protected Exchange tenant configuration is missing.')
    return config
def get(config,path):
    request=urllib.request.Request('http://127.0.0.1:3000/api/v1/tenant'+path,headers={'X-API-Key':config['coreApiKey'],'Accept':'application/json'})
    with urllib.request.urlopen(request,timeout=20) as response:return json.load(response)
def inspect(config):
    identity=get(config,'/identity');tenant=str(config['coreTenantId'])
    if str(identity.get('tenantId'))!=tenant or identity.get('network')!='mainnet-beta':raise ValueError('Core tenant/Mainnet identity mismatch.')
    database=core_database()
    solana=sql_json(sql(database,"""BEGIN READ ONLY; SELECT coalesce(json_agg(r),'[]'::json) FROM (
      SELECT h.id::text AS id,h.label,h.network,h.status,h.custody_provider AS "custodyProvider",
      h.next_account_index AS "nextIndex",EXISTS(SELECT 1 FROM wallet_accounts a WHERE a.hd_wallet_id=h.id
      AND a.tenant_id=h.tenant_id AND a.account_index=0 AND a.status='active' AND a.wallet_type='hd_child') AS "hasChild0"
      FROM hd_wallets h WHERE h.tenant_id="""+tenant+""" AND h.network='mainnet-beta' AND h.status='active'
      AND NOT EXISTS(SELECT 1 FROM wallet_accounts a WHERE a.hd_wallet_id=h.id AND a.wallet_type='hot') ORDER BY h.id
      )r; ROLLBACK;"""))
    result=[]
    for network in NETWORKS:
        selected=str(config.get('roots',{}).get(network,''));candidates=[]
        if network=='solana-mainnet':
            for row in solana:
                if row['hasChild0'] and row['nextIndex']>0 and row['custodyProvider']=='rust-remote':
                    candidates.append({'id':row['id'],'label':row['label'],'hasChild0':True})
            ready=True
        else:
            health=get(config,'/networks/'+network+'/health')
            if health.get('networkId')!=network:raise ValueError('Network identity mismatch.')
            ready=health.get('ready') is True and health.get('executionReady') is True
            for row in get(config,'/networks/'+network+'/hd-wallets').get('items',[]):
                if row.get('network_id')!=network or str(row.get('tenant_id'))!=tenant or row.get('status')!='active' or row.get('kind')!='hd' or int(row.get('next_index',0))<1:continue
                accounts=get(config,'/networks/'+network+'/accounts?rootId='+quote(row['id'],safe='')).get('items',[])
                if any(a.get('root_id')==row['id'] and a.get('network_id')==network and str(a.get('tenant_id'))==tenant and str(a.get('account_index'))=='0' and a.get('status')=='active' for a in accounts):
                    candidates.append({'id':row['id'],'label':row.get('label',''),'hasChild0':True})
        result.append({'networkId':network,'ready':ready,'configuredRoot':selected or None,'configuredRootValid':any(r['id']==selected for r in candidates),'choices':candidates})
    return {'tenantId':tenant,'coreDatabase':database,'networks':result}
