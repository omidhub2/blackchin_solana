#!/usr/bin/env python3
"""Restore the existing protected Walwel credential in the fresh local core."""
import hashlib
import json
import os
import re
import shlex
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

if os.geteuid()!=0:raise SystemExit('Run with sudo. No keys are printed.')
values={}
for line in Path('/etc/walwel/api.env').read_text().splitlines():
    parts=shlex.split(line,comments=True)
    if len(parts)==1 and '=' in parts[0]:
        name,value=parts[0].split('=',1);values[name]=value
key=values['WALWEL_CORE_API_KEY'];tenant=values['WALWEL_TENANT_ID'];base=values['WALWEL_CORE_URL']
if not re.fullmatch(r'[1-9][0-9]*',tenant) or tenant=='1':raise SystemExit('Dedicated non-corporate Walwel tenant required.')
if not re.fullmatch(r'http://127\.0\.0\.1:[0-9]+/api/v1/tenant',base):raise SystemExit('Expected private core URL.')
if not re.fullmatch(r'[A-Za-z0-9_-]{8,32}\.[A-Za-z0-9_-]{20,128}',key):raise SystemExit('Protected credential format requires inspection.')
prefix=key.split('.',1)[0];digest=hashlib.sha256(key.encode()).hexdigest()
scopes=['wallets:read','wallets:write','addresses:write','hot-wallets:manage','deposits:read','withdrawals:read','withdrawals:estimate','withdrawals:approve','withdrawals:submit','transactions:read']
q=lambda value:"'"+str(value).replace("'","''")+"'"
statement="""BEGIN;
SELECT pg_advisory_xact_lock(hashtext('restore-walwel-core-link'));
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM tenants WHERE id=TENANT AND (tenant_code<>'walwel-mainnet' OR metadata->>'application' IS DISTINCT FROM 'walwel'))
 OR EXISTS(SELECT 1 FROM tenants WHERE tenant_code='walwel-mainnet' AND id<>TENANT)
 THEN RAISE EXCEPTION 'Tenant identity conflict'; END IF;
 IF EXISTS(SELECT 1 FROM tenant_api_credentials WHERE key_prefix=PREFIX AND (tenant_id<>TENANT OR secret_hash<>decode(DIGEST,'hex') OR status<>'active' OR revoked_at IS NOT NULL))
 THEN RAISE EXCEPTION 'Credential identity conflict'; END IF;
END $guard$;
INSERT INTO tenants(id,tenant_code,display_name,status,metadata)
VALUES(TENANT,'walwel-mainnet','Walwel','active','{"application":"walwel"}') ON CONFLICT(id) DO NOTHING;
INSERT INTO tenant_api_credentials(tenant_id,key_prefix,secret_hash,scopes)
VALUES(TENANT,PREFIX,decode(DIGEST,'hex'),SCOPES) ON CONFLICT(key_prefix) DO NOTHING;
SELECT setval(pg_get_serial_sequence('tenants','id'),GREATEST((SELECT max(id) FROM tenants),(SELECT last_value FROM tenants_id_seq)));
COMMIT;
"""
statement=statement.replace('TENANT',tenant).replace('PREFIX',q(prefix)).replace('DIGEST',q(digest)).replace('SCOPES','ARRAY['+','.join(q(s) for s in scopes)+']::text[]')
result=subprocess.run(['/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-v','ON_ERROR_STOP=1','-d','blackchin_core_local'],input=statement,text=True,capture_output=True)
if result.returncode:raise SystemExit('Restore stopped by database identity validation. No keys printed.')
for path in ['/identity']+['/networks/'+n+'/assets' for n in ['bsc-mainnet','ethereum-mainnet','tron-mainnet','polygon-mainnet']]:
    try:
        request=urllib.request.Request(base+path,headers={'X-API-Key':key,'Accept':'application/json'})
        with urllib.request.urlopen(request,timeout=20) as response:data=json.load(response)
        if path=='/identity' and (str(data.get('tenantId'))!=tenant or data.get('purpose')!='walwel'):raise RuntimeError('Identity mismatch')
        print(json.dumps({'check':path,'ok':True,**({'assets':len(data.get('items',[]))} if path!='/identity' else {})}))
    except urllib.error.HTTPError as error:raise SystemExit('Core check failed: HTTP '+str(error.code)+' '+path)
print('Existing Walwel tenant credential restored in local core. No keys rotated or payment submitted.')
