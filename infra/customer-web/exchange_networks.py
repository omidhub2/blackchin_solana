"""Protected network metadata inspection. Never returns credentials or custody material."""
import json,os,re,shutil,subprocess,urllib.request
from pathlib import Path
from urllib.parse import urlparse,quote

NETWORKS=('bsc-mainnet','ethereum-mainnet','polygon-mainnet','solana-mainnet','tron-mainnet','ton-mainnet')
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
    result=subprocess.run([shutil.which('runuser') or '/usr/sbin/runuser','-u','postgres','--','psql','-X','-v','ON_ERROR_STOP=1','-At','-d',database],input=query,text=True,capture_output=True,check=True,cwd='/')
    return result.stdout.strip()
def core_database():
    pid=subprocess.run(['systemctl','show','blackchin-api','-p','MainPID','--value'],text=True,capture_output=True,check=True).stdout.strip()
    if not pid.isdigit() or int(pid)<2:raise ValueError('Core API is not running.')
    values=dict(item.split(b'=',1) for item in Path('/proc/'+pid+'/environ').read_bytes().split(b'\0') if b'=' in item)
    url=urlparse(values.get(b'DATABASE_URL',b'').decode())
    database=url.path.lstrip('/')
    if url.hostname not in ('127.0.0.1','localhost') or not re.fullmatch(r'[a-zA-Z0-9_]+',database):raise ValueError('Running local core database identity is unavailable.')
    return database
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
    solana=json.loads(sql(database,"""BEGIN READ ONLY; SELECT coalesce(json_agg(r),'[]'::json) FROM (
      SELECT h.id::text AS id,h.label,h.network,h.status,h.custody_provider AS "custodyProvider",
      h.next_account_index AS "nextIndex",EXISTS(SELECT 1 FROM wallet_accounts a WHERE a.hd_wallet_id=h.id
      AND a.tenant_id=h.tenant_id AND a.account_index=0 AND a.status='active' AND a.wallet_type='hd_child') AS "hasChild0"
      FROM hd_wallets h WHERE h.tenant_id="""+tenant+""" AND h.network='mainnet-beta' AND h.status='active'
      AND NOT EXISTS(SELECT 1 FROM wallet_accounts a WHERE a.hd_wallet_id=h.id AND a.wallet_type='hot') ORDER BY h.id
      )r; ROLLBACK;""").splitlines()[-2])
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
