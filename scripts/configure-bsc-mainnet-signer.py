#!/usr/bin/env python3
"""Stage isolated BSC Mainnet receive-only configs; start only its signer."""
import argparse
import json
import os
from pathlib import Path
import pwd
import runpy
import secrets
import socket
import subprocess
import time

NETWORK = 'bsc-mainnet'
SUFFIX = 'bsc_mainnet'
PORT = 3220
CHAIN = 56
RPC = 'https://bsc-dataseed.bnbchain.org'
GENESIS = '0x0d21840abff46b96c84b2ac9e10e4f5cdaeb5693cb665db62a2f3b02d2d57b5b'
COMMIT = 'a9883e58ef818b53d7c7d6ccc3358d208c9d4242'
RELEASE = Path('/opt/blackchin-evm/releases') / COMMIT
FOLDER = Path('/etc/blackchin-evm') / SUFFIX
CORE_KEYS = Path('/etc/blackchin-production/evm') / NETWORK


def prepare():
    if os.geteuid() != 0:
        raise SystemExit('Run --prepare with sudo. No administrator token is required.')
    helper = runpy.run_path(str(Path(__file__).with_name('evm-runtime-helpers.py')))
    run, rpc, directory, save = (helper[name] for name in ('run','rpc','directory','save'))
    if RELEASE.is_symlink() or (RELEASE/'DEPLOYED_COMMIT').read_text().strip() != COMMIT:
        raise RuntimeError('Expected immutable installed EVM runtime is missing.')
    if not FOLDER.is_dir() or FOLDER.is_symlink() or not (FOLDER/'migration/migrator.json').is_file():
        raise RuntimeError('Prepare the independent Mainnet databases first.')
    targets = [FOLDER/name for name in ('api','worker','signer','review','api.json','worker.json','signer.json','review-entry.json','bridge-entry.json')]
    dropin = Path('/etc/systemd/system/blackchin-evm-signer@'+SUFFIX+'.service.d')
    if any(path.exists() or path.is_symlink() for path in [*targets,CORE_KEYS,dropin]):
        raise RuntimeError('Existing Mainnet configuration preserved. Inspect before resuming.')
    users = {kind:'evm_'+SUFFIX+'_'+kind for kind in ('api','worker','signer')}
    for user in [*users.values(),'blackchin','blackchin-authority-review']:
        pwd.getpwnam(user)
    run('systemctl','is-active','--quiet','blackchin-evm-'+NETWORK+'-vault-agent.service')
    run('systemctl','cat','blackchin-evm-signer@.service',stdout=subprocess.DEVNULL)
    for number in (PORT,PORT+2,PORT+3):
        with socket.socket() as check:
            check.bind(('127.0.0.1',number))
    if int(rpc(RPC,'eth_chainId'),16) != CHAIN or rpc(RPC,'eth_getBlockByNumber',['0x0',False])['hash'] != GENESIS:
        raise RuntimeError(NETWORK+': RPC identity mismatch.')
    head = int(rpc(RPC,'eth_blockNumber'),16)
    start = max(0,head-20)
    if CHAIN == 1:
        start = min(start,int(rpc(RPC,'eth_getBlockByNumber',['finalized',False])['number'],16))
    block = rpc(RPC,'eth_getBlockByNumber',[hex(start),True])
    if not block or int(block['number'],16) != start or not isinstance(block['transactions'],list):
        raise RuntimeError('Mainnet full-block RPC verification failed.')
    for kind,user in users.items():
        directory(FOLDER/kind,user)
    directory(FOLDER/'review','blackchin-authority-review')
    directory(CORE_KEYS,'blackchin')
    copies = {
        'bridge':[(FOLDER/'api/bridge.key',users['api']),(CORE_KEYS/'bridge.key','blackchin')],
        'authorization':[(FOLDER/'worker/authorization.key',users['worker']),(CORE_KEYS/'authorization.key','blackchin')],
        'signer':[(FOLDER/'signer/transport.key',users['signer']),(FOLDER/'worker/signer.key',users['worker'])],
        'authority':[(FOLDER/'review/transport.key','blackchin-authority-review'),(FOLDER/'worker/authority.key',users['worker'])],
        'webhook':[(FOLDER/'api/webhook.key',users['api']),(FOLDER/'worker/webhook.key',users['worker'])],
    }
    for targets in copies.values():
        value = secrets.token_hex(32)+'\n'
        for path,group in targets:
            save(path,value,group)
    private = run('openssl','genpkey','-algorithm','ED25519',capture_output=True).stdout
    public = run('openssl','pkey','-pubout',input=private,capture_output=True).stdout
    save(FOLDER/'review/authority-private.pem',private.decode(),'blackchin-authority-review')
    save(FOLDER/'signer/authority-public.pem',public.decode(),users['signer'])
    def template(name):
        return json.loads((Path(__file__).resolve().parents[1]/'infra/evm'/name).read_text().replace('bsc-mainnet',NETWORK).replace('bsc_mainnet',SUFFIX))
    for kind in users:
        config = template(kind+'.json.example')
        config.update(port=PORT+{'api':0,'worker':1,'signer':2}[kind],scannerStartHeight=str(start),nativeTraceMode='direct-only')
        if kind != 'signer':
            config.update(rpcUrl=RPC,genesisHash=GENESIS,confirmations=20,withdrawalsEnabled=False)
        if kind == 'api':
            config['executionEnabled'] = False
        if kind == 'worker':
            config.update(signerUrl=f'http://127.0.0.1:{PORT+2}/',authorityUrl=f'http://127.0.0.1:{PORT+3}/')
        save(FOLDER/(kind+'.json'),json.dumps(config,indent=2)+'\n',users[kind])
    review = template('review.json.example')['networks'][0]
    review.update(port=PORT+3,rpcUrl=RPC,genesisHash=GENESIS,confirmations=20)
    save(FOLDER/'review-entry.json',json.dumps(review,indent=2)+'\n','blackchin-authority-review')
    bridge = {'networkId':NETWORK,'url':f'http://127.0.0.1:{PORT}/','keyFile':str(CORE_KEYS/'bridge.key'),'authorizationKeyFile':str(CORE_KEYS/'authorization.key')}
    save(FOLDER/'bridge-entry.json',json.dumps(bridge,indent=2)+'\n','blackchin')
    dropin.mkdir(mode=0o755)
    save(dropin/'10-pinned-runtime.conf','[Service]\nWorkingDirectory='+str(RELEASE)+'\n','root')
    run('systemctl','daemon-reload')
    service = 'blackchin-evm-signer@'+SUFFIX+'.service'
    run('systemctl','enable','--now',service)
    probe = "import {readFileSync} from 'node:fs'; import {privateClient} from '"+str(RELEASE/'services/evm/transport.mjs')+"'; const c=JSON.parse(readFileSync(process.env.EVM_CONFIG_FILE)); const call=privateClient({networkId:c.networkId,key:readFileSync(c.signerKeyFile,'utf8').trim(),audience:'signer',url:c.signerUrl}); try{const r=await call('/health');if(r.ready!==true||r.networkId!==c.networkId)process.exit(1);}catch{process.exit(1);}"
    for _ in range(20):
        result = subprocess.run(['runuser','-u',users['worker'],'--','env','EVM_CONFIG_FILE='+str(FOLDER/'worker.json'),'/usr/bin/node','--input-type=module','-e',probe],cwd='/',capture_output=True)
        if result.returncode == 0:
            print(NETWORK+': signer authenticated health verified.')
            print('Receive-only API/worker configuration staged; those services were NOT started.')
            print('Registry entries staged only. Existing core/testnet registries and services unchanged.')
            print('No HD root, address or payment created. Do not deposit yet.')
            return
        time.sleep(1)
    raise RuntimeError('Mainnet signer probe failed. Private files preserved for inspection.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare',action='store_true')
    args = parser.parse_args()
    if args.prepare:
        try:
            prepare()
        except Exception as error:
            raise SystemExit('BSC Mainnet configuration stopped: '+str(error)) from None
    else:
        print('BSC MAINNET ONLY: stage receive-only configuration; start signer on loopback 3222.')
        print('Do not start API/worker until the receive-only runtime is installed and verified.')
