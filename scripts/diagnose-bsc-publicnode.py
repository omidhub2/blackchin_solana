#!/usr/bin/env python3
"""Reproduce the BSC scanner's next reads; never write chain/database state."""
import json
import argparse
import os
from pathlib import Path
import re
import runpy
import subprocess


def main(max_blocks=25):
    if os.geteuid()!=0:raise RuntimeError('SUDO_REQUIRED_FOR_PROTECTED_TOKEN')
    tool=runpy.run_path(str(Path(__file__).with_name('activate-publicnode-access.py')))
    helper=runpy.run_path(str(Path(__file__).with_name('stage-publicnode-access.py')))
    if not helper['ENV'].is_file():raise RuntimeError('PROTECTED_TOKEN_REQUIRED')
    network='bsc-mainnet';token=helper['token_value']();state=helper['database_state'](network)
    config=json.loads(tool['protected'](Path('/etc/blackchin-evm/bsc_mainnet/worker.json'))[0])
    if config.get('networkId')!=network:raise RuntimeError('NETWORK_CONFIGURATION_MISMATCH')
    url,_=helper['request_auth'](network,token,'endpoint-path');config=tool['connected_config'](config,network,url)
    runtime=Path(tool['run']('systemctl','show','blackchin-evm-worker@bsc_mainnet','-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()).resolve(strict=True)
    if runtime.parent!=Path('/opt/blackchin-evm/releases') or runtime.stat().st_uid!=0 or runtime.stat().st_mode&0o022:raise RuntimeError('UNEXPECTED_RUNTIME')
    query="SELECT COALESCE(json_agg(address),'[]'::json) FROM evm_accounts WHERE network_id='bsc-mainnet' AND status='active';"
    accounts=json.loads(tool['run']('/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_bsc_mainnet',input=query,capture_output=True,text=True).stdout.strip())
    if any(not re.fullmatch('0x[a-fA-F0-9]{40}',address) for address in accounts):raise RuntimeError('INVALID_ACCOUNT_ADDRESS')
    payload={'runtime':str(runtime),'config':config,'state':state,'accounts':accounts,'transferTopic':helper['TRANSFER'],'maxBlocks':max_blocks}
    source=Path(__file__).with_name('publicnode-rpc-diagnostics.mjs').read_text().replace('export function safeRpcResult','function safeRpcResult').replace('export async function probePublicNodeScanner','async function probePublicNodeScanner')
    code=source+"\nconst{readFileSync}=await import('node:fs');await probePublicNodeScanner(JSON.parse(readFileSync(0,'utf8')));"
    output=tool['run']('/usr/sbin/runuser','-u','evm_bsc_mainnet_worker','--','/usr/bin/node','--input-type=module','-e',code,input=json.dumps(payload),capture_output=True,text=True,timeout=120)
    for line in output.stdout.splitlines():print(json.dumps(json.loads(line)),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--blocks',type=int,choices=(25,50,100),default=25)
    try:main(parser.parse_args().blocks)
    except Exception:raise SystemExit('Read-only BSC diagnosis stopped. No credentials printed; no service/configuration/cursor changed.') from None
