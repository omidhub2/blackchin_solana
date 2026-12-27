#!/usr/bin/env python3
"""Read-only BSC and Walwel checks. Never signs or submits a transfer."""
import json
import os
import shlex
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

if os.geteuid()!=0:raise SystemExit('Run with sudo to read the protected service settings.')
def query(statement):
    result=subprocess.run(['/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-qAt','-v','ON_ERROR_STOP=1','-d','blackchin_evm_bsc_mainnet','-c','BEGIN READ ONLY; '+statement+' COMMIT;'],check=True,text=True,capture_output=True)
    return json.loads(result.stdout.strip() or 'null')
def emit(check,**result):print(json.dumps({'check':check,**result}),flush=True)
values={}
for line in Path('/etc/walwel/api.env').read_text().splitlines():
    parts=shlex.split(line,comments=True)
    if len(parts)==1 and '=' in parts[0]:
        name,value=parts[0].split('=',1);values[name]=value
for path in ['/identity','/networks/bsc-mainnet/health','/networks/bsc-mainnet/assets']:
    try:
        request=urllib.request.Request(values['WALWEL_CORE_URL']+path,headers={'X-API-Key':values['WALWEL_CORE_API_KEY'],'Accept':'application/json'})
        with urllib.request.urlopen(request,timeout=20) as response:data=json.load(response)
        if path=='/identity':emit('walwel_core_identity',ok=str(data.get('tenantId'))==values['WALWEL_TENANT_ID'] and data.get('purpose')=='walwel')
        elif path.endswith('health'):emit('bsc_health',ready=data.get('ready'),executionReady=data.get('executionReady'),withdrawalsEnabled=data.get('withdrawalsEnabled'),policyMode=data.get('policyMode'))
        else:emit('assets',enabled=sum(row.get('enabled') is True for row in data.get('items',[])))
    except urllib.error.HTTPError as error:emit('core'+path,ok=False,httpStatus=error.code)
    except Exception:emit('core'+path,ok=False,error='PROBE_UNAVAILABLE')
workers=query("SELECT coalesce(json_agg(r),'[]') FROM (SELECT name,status,EXTRACT(EPOCH FROM now()-last_success)::int AS age_seconds,last_error FROM evm_worker_health ORDER BY name) r;")
emit('workers',items=workers)
cursor=query("SELECT coalesce(json_agg(r),'[]') FROM (SELECT network_id,height::text,status FROM evm_scanner_cursor WHERE network_id='bsc-mainnet') r;")
config=json.loads(Path('/etc/blackchin-evm/bsc_mainnet/worker.json').read_text())
release=Path(subprocess.check_output(['/usr/bin/systemctl','show','blackchin-evm-worker@bsc_mainnet','-p','WorkingDirectory','--value'],text=True).strip())
code="import{readFileSync}from 'node:fs'; const{rpcFor}=await import("+json.dumps((release/'services/evm/config.mjs').as_uri())+");try{const rpc=rpcFor(JSON.parse(readFileSync(0,'utf8')));await rpc.verifyNetworkIdentity();console.log(JSON.stringify({head:String(await rpc.head()),finalized:String(await rpc.finalizedHeight())}));}catch(e){console.log(JSON.stringify({error:/^[A-Z_]{1,80}$/.test(e.code||'')?e.code:'RPC_UNAVAILABLE'}));process.exitCode=1;}"
result=subprocess.run(['/usr/bin/node','--input-type=module','-e',code],input=json.dumps(config),text=True,capture_output=True,timeout=60)
try:head=json.loads(result.stdout.strip())
except ValueError:head={'error':'RPC_UNAVAILABLE'}
if cursor and 'head' in head:
    row=cursor[0];emit('scanner_progress',status=row['status'],height=row['height'],head=head['head'],finalized=head['finalized'],blocksBehindFinalized=max(0,int(head['finalized'])-int(row['height'])))
else:emit('scanner_progress',cursor=cursor,rpc=head)
tables=query("SELECT coalesce(json_agg(tablename),'[]') FROM pg_tables WHERE schemaname='public' AND tablename IN ('evm_policies','evm_network_policies','evm_destinations');")
for table in tables:
    if table=='evm_destinations':
        emit(table,columns=query("SELECT json_agg(column_name) FROM information_schema.columns WHERE table_name='evm_destinations';"))
    else:
        emit(table,items=query("SELECT coalesce(json_agg(r),'[]') FROM (SELECT * FROM "+table+" LIMIT 20) r;"))
print('Read-only checks finished. No transaction submitted. No credentials printed.')

accounts=query("""SELECT coalesce(json_agg(r),'[]') FROM (
 SELECT a.tenant_id,a.root_id,a.id,a.account_index::text,a.address,a.status,r.label,r.status AS root_status
 FROM evm_accounts a JOIN evm_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id
 WHERE a.network_id='bsc-mainnet' AND a.account_index IN(0,1)
 ORDER BY a.tenant_id,a.root_id,a.account_index LIMIT 40) r;""")
balance_code = """
import {readFileSync} from 'node:fs';
const input=JSON.parse(readFileSync(0,'utf8'));
const {rpcFor}=await import(input.module);
try {
 const rpc=rpcFor(input.config);
 await rpc.verifyNetworkIdentity();
 for(const account of input.accounts){
  try{
   const balance=await rpc.getBalance(account.address,{kind:'native'});
   console.log(JSON.stringify({check:'bsc_child_balance',...account,balanceWei:balance}));
  }catch{console.log(JSON.stringify({check:'bsc_child_balance',...account,error:'BALANCE_UNAVAILABLE'}));}
 }
}catch{console.log(JSON.stringify({check:'bsc_child_balances',error:'RPC_UNAVAILABLE'}));process.exitCode=1;}
"""
try:
    probe=subprocess.run(['/usr/bin/node','--input-type=module','-e',balance_code],
        input=json.dumps({'module':(release/'services/evm/config.mjs').as_uri(),'config':config,'accounts':accounts}),
        text=True,capture_output=True,timeout=120)
    for line in probe.stdout.splitlines():
        try:
            row=json.loads(line)
            if row.get('check') in ('bsc_child_balance','bsc_child_balances'):print(json.dumps(row),flush=True)
        except ValueError:pass
except Exception:
    emit('bsc_child_balances',error='PROBE_UNAVAILABLE')
