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
        elif path.endswith('health'):emit('bsc_health',ready=data.get('ready'),executionReady=data.get('executionReady'),withdrawalsEnabled=data.get('withdrawalsEnabled'))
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
