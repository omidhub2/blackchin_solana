#!/usr/bin/env python3
"""Prepare fresh BSC MAINNET database identities only; starts no service."""
import argparse
from pathlib import Path
import runpy

GENESIS = '0x0d21840abff46b96c84b2ac9e10e4f5cdaeb5693cb665db62a2f3b02d2d57b5b'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    helper = runpy.run_path(str(Path(__file__).with_name('prepare-evm-testnet-host.py')))
    prepare = helper['prepare']
    prepare.__globals__['NETWORKS'] = {'bsc-mainnet': GENESIS}
    if args.prepare:
        prepare()
        print('BSC Mainnet databases prepared. No Mainnet key, wallet, service or payment created.')
    else:
        roles, databases = helper['identifiers']('bsc-mainnet')
        print('BSC MAINNET ONLY: ' + ', '.join(databases.values()))
        print('Six new OS/PostgreSQL identities; existing testnets and Solana remain unchanged.')
