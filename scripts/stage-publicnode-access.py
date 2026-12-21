#!/usr/bin/env python3
"""Store a protected provider token and verify read-only Mainnet archive access.

No service/configuration/cursor/policy changes. Credentials never enter argv/logs.
"""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import time
import warnings
import urllib.error
import urllib.parse
import urllib.request

BASE=Path('/etc/blackchin-evm')
ENV=BASE/'publicnode.env'
PROFILE=BASE/'publicnode-verified.json'
NETWORKS={
 'bsc-mainnet':('56','https://bsc-rpc.publicnode.com','0x0d21840abff46b96c84b2ac9e10e4f5cdaeb5693cb665db62a2f3b02d2d57b5b'),
 'polygon-mainnet':('137','https://polygon-bor-rpc.publicnode.com','0xa9c28ce2141b56c474f1dc504bee9b01eb1bd7d1a507580d5519d4437a97de1b')}
TRANSFER='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
MODES=('bearer','x-api-key','x-token','query-token','query-apikey')


class ProbeError(Exception):pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise ProbeError('RPC_REDIRECT_REJECTED')


def request_auth(network,token,mode):
    endpoint=NETWORKS[network][1]
    headers={'Content-Type':'application/json'}
    if mode=='bearer':headers['Authorization']='Bearer '+token
    elif mode in ('x-api-key','x-token'):headers[mode]=token
    elif mode in ('query-token','query-apikey'):endpoint+='?'+urllib.parse.urlencode({mode.removeprefix('query-'):token})
    elif mode is not None:raise ProbeError('UNKNOWN_AUTHENTICATION_MODE')
    return endpoint,headers


def rpc(network,token,mode,method,params):
    endpoint,headers=request_auth(network,token,mode)
    payload=json.dumps({'jsonrpc':'2.0','id':1,'method':method,'params':params}).encode()
    req=urllib.request.Request(endpoint,data=payload,headers=headers,method='POST')
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as response:
            body=json.load(response)
    except urllib.error.HTTPError as error:raise ProbeError('RPC_HTTP_'+str(error.code)) from None
    except ProbeError:raise
    except Exception:raise ProbeError('RPC_REQUEST_FAILED') from None
    finally:time.sleep(0.4)
    if not isinstance(body,dict) or body.get('id')!=1 or body.get('jsonrpc')!='2.0' or body.get('error') or 'result' not in body:raise ProbeError('RPC_RESPONSE_REJECTED')
    return body['result']


def write_private(path,data):
    temporary=path.with_name(path.name+'.next-'+str(os.getpid()))
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
    os.chown(temporary,0,0);temporary.replace(path)


def token_value():
    if ENV.exists() or ENV.is_symlink():
        stat=ENV.lstat()
        if ENV.is_symlink() or stat.st_uid!=0 or stat.st_mode&0o077:raise ProbeError('UNSAFE_TOKEN_FILE')
        value=ENV.read_text().strip()
        if not value.startswith('PUBLICNODE_API_TOKEN='):raise ProbeError('INVALID_TOKEN_FILE')
        token=json.loads(value.split('=',1)[1])
    else:
        warnings.simplefilter('error',getpass.GetPassWarning)
        token=getpass.getpass('PublicNode API token (hidden): ').strip()
        if not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9._~+/=\-]{10,4096}',token):raise ProbeError('INVALID_TOKEN_FORMAT')
        write_private(ENV,'PUBLICNODE_API_TOKEN='+json.dumps(token)+'\n')
        print('PublicNode token saved with root-only access. No service changed.',flush=True)
    if not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9._~+/=\-]{10,4096}',token):raise ProbeError('INVALID_TOKEN_FORMAT')
    return token


def database_state(network):
    if network not in NETWORKS:raise ProbeError('UNKNOWN_NETWORK')
    query="SELECT json_build_object('instance',(SELECT row_to_json(i) FROM evm_instance i),'cursor',(SELECT row_to_json(c) FROM evm_scanner_cursor c),'tokens',(SELECT json_agg(contract_address ORDER BY id) FROM evm_assets WHERE enabled AND kind='erc20'));"
    result=subprocess.run(['/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-d','blackchin_evm_'+network.replace('-','_')],input=query,text=True,capture_output=True,check=True,cwd='/')
    state=json.loads(result.stdout.strip());instance=state['instance'];cursor=state['cursor']
    if instance['network_id']!=network or str(instance['chain_id'])!=NETWORKS[network][0] or instance['genesis_hash'].lower()!=NETWORKS[network][2] or not cursor or cursor['network_id']!=network or cursor['status']!='running':raise ProbeError('DATABASE_OR_CURSOR_IDENTITY_REJECTED')
    tokens=state['tokens'] or []
    if not tokens or any(not re.fullmatch(r'0x[a-fA-F0-9]{40}',address) for address in tokens):raise ProbeError('TOKEN_CATALOG_REQUIRED')
    return {'height':int(cursor['height']),'hash':cursor['block_hash'].lower(),'tokens':tokens}


def logs(network,token,mode,state,contracts):
    block=hex(state['height'])
    result=rpc(network,token,mode,'eth_getLogs',[{'fromBlock':block,'toBlock':block,'address':contracts,'topics':[TRANSFER,None,['0x'+'0'*63+'1']]}])
    if not isinstance(result,list):raise ProbeError('INVALID_TOKEN_LOGS')
    return result


def main():
    if os.geteuid()!=0:raise ProbeError('SUDO_REQUIRED_FOR_PROTECTED_TOKEN_AND_LOCAL_DATABASE')
    stat=BASE.lstat()
    if BASE.is_symlink() or stat.st_uid!=0 or stat.st_mode&0o022:raise ProbeError('UNSAFE_CONFIGURATION_DIRECTORY')
    token=token_value();states={network:database_state(network) for network in NETWORKS}
    # BSC's stored historical log request must reject anonymous access before
    # the same read can establish which credential format the provider accepts.
    state=states['bsc-mainnet']
    try:logs('bsc-mainnet','',None,state,state['tokens'][:1])
    except ProbeError as error:
        if str(error)!='RPC_HTTP_403':raise ProbeError('ANONYMOUS_ARCHIVE_AUTH_CONTROL_UNAVAILABLE_RETRY_LATER') from None
    else:raise ProbeError('ANONYMOUS_ARCHIVE_NOW_AVAILABLE_AUTH_FORMAT_NOT_ESTABLISHED')
    verified_mode=None
    for mode in MODES:
        try:logs('bsc-mainnet',token,mode,state,state['tokens'][:1])
        except ProbeError as error:print('BSC authentication probe '+mode+': '+str(error),flush=True)
        else:
            try:logs('bsc-mainnet','',None,state,state['tokens'][:1])
            except ProbeError as error:
                if str(error)!='RPC_HTTP_403':raise ProbeError('ARCHIVE_AUTH_CONTROL_UNAVAILABLE_RETRY_LATER') from None
            else:raise ProbeError('AUTHENTICATION_FORMAT_NOT_ESTABLISHED')
            verified_mode=mode;break
    if verified_mode is None:raise ProbeError('PUBLICNODE_ARCHIVE_AUTHORIZATION_NOT_VERIFIED_CHECK_PUBLICNODE_TOKEN_AND_PROVIDER_USAGE_GUIDE')
    for network,(chain,_,genesis) in NETWORKS.items():
        state=states[network]
        if int(rpc(network,token,verified_mode,'eth_chainId',[]),16)!=int(chain):raise ProbeError('RPC_CHAIN_ID_MISMATCH')
        if rpc(network,token,verified_mode,'eth_getBlockByNumber',['0x0',False])['hash'].lower()!=genesis:raise ProbeError('RPC_GENESIS_MISMATCH')
        block=rpc(network,token,verified_mode,'eth_getBlockByNumber',[hex(state['height']),False])
        if not block or int(block['number'],16)!=state['height'] or block['hash'].lower()!=state['hash']:raise ProbeError('SAVED_CANONICAL_CURSOR_MISMATCH')
        child=rpc(network,token,verified_mode,'eth_getBlockByNumber',[hex(state['height']+1),True])
        if not child or int(child['number'],16)!=state['height']+1 or child['parentHash'].lower()!=state['hash'] or not isinstance(child.get('transactions'),list):raise ProbeError('NEXT_CANONICAL_BLOCK_REQUIRED')
        for offset in range(0,len(state['tokens']),5):logs(network,token,verified_mode,state,state['tokens'][offset:offset+5])
        print(network+': chain, genesis, saved cursor, next block and registered token archive logs verified.',flush=True)
    write_private(PROFILE,json.dumps({'version':1,'authenticationMode':verified_mode,'verifiedAt':int(time.time()),'networks':states},indent=2)+'\n')
    print('PublicNode access verified. Protected token/profile saved. Services and scanner cursors unchanged. No payment sent.')


if __name__=='__main__':
    try:main()
    except ProbeError as error:raise SystemExit('PublicNode preparation stopped: '+str(error)) from None
    except Exception:raise SystemExit('PublicNode preparation stopped by a local validation or RPC check. No credentials printed; no service/cursor changed.') from None
