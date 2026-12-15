#!/usr/bin/env python3
"""Prepare independent Ethereum Mainnet databases, Vault Agent and signer only."""
import argparse
import getpass
import os
from pathlib import Path
import runpy

NETWORK='ethereum-mainnet'
GENESIS='0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3'
RPC='https://ethereum-rpc.publicnode.com'
HERE=Path(__file__).parent


def load(name):
    return runpy.run_path(str(HERE/name))


def databases():
    prepare=load('prepare-evm-testnet-host.py')['prepare']
    prepare.__globals__['NETWORKS']={NETWORK:GENESIS}
    prepare()


def vault(token):
    bootstrap=load('bootstrap-evm-testnet-vault.py')['bootstrap']
    bootstrap.__globals__['NETWORKS']=(NETWORK,)
    bootstrap(token)


def signer():
    configure=load('configure-bsc-mainnet-signer.py')['prepare']
    configure.__globals__.update(NETWORK=NETWORK,SUFFIX='ethereum_mainnet',PORT=3230,CHAIN=1,RPC=RPC,GENESIS=GENESIS,
        FOLDER=Path('/etc/blackchin-evm/ethereum_mainnet'),CORE_KEYS=Path('/etc/blackchin-production/evm/ethereum-mainnet'))
    configure()


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    modes=parser.add_mutually_exclusive_group()
    for mode in ('prepare','databases','vault','signer'):
        modes.add_argument('--'+mode,action='store_true')
    args=parser.parse_args()
    if not any(vars(args).values()):
        print('Ethereum Mainnet only: chain 1, three fresh databases, six identities, independent Transit key and signer port 3232.')
        print('API/worker execution remains disabled. No HD root, address, token enablement or payment created.')
    else:
        if os.geteuid()!=0:raise SystemExit('Run the selected preparation phase with sudo.')
        token=None
        try:
            if args.prepare or args.vault:
                token=getpass.getpass('Vault administrator token (hidden): ')
                if not token.strip():raise ValueError('Vault administrator token is required.')
                load('bootstrap-evm-testnet-vault.py')['request']('auth/token/lookup-self',token)
            # RPC identity and finalized-block support are verified before creating databases.
            rpc=load('configure-evm-testnet-services.py')['rpc']
            if int(rpc(RPC,'eth_chainId'),16)!=1 or rpc(RPC,'eth_getBlockByNumber',['0x0',False])['hash']!=GENESIS:
                raise RuntimeError('Ethereum Mainnet RPC identity mismatch.')
            if not rpc(RPC,'eth_getBlockByNumber',['finalized',False]):raise RuntimeError('Finalized blocks unavailable.')
            if args.prepare or args.databases:databases()
            if args.prepare or args.vault:vault(token)
            if args.prepare or args.signer:signer()
            print('Ethereum Mainnet preparation phase complete. Existing Solana/BSC/testnet identities preserved.')
            print('API/worker are not activated. No HD root, address or payment created. Do not deposit yet.')
        except Exception as error:
            raise SystemExit('Ethereum Mainnet preparation stopped: '+str(error)+'. Existing resources preserved; inspect before retrying.') from None
        finally:
            token=None
