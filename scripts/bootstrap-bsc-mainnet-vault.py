#!/usr/bin/env python3
"""Create only the independent BSC Mainnet Transit identity and Vault Agent."""
import argparse
import getpass
import os
from pathlib import Path
import runpy


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    if not args.prepare:
        print('BSC MAINNET ONLY: independent Transit key, restricted AppRole and Vault Agent.')
        print('No HD root, address, signer/API/worker or payment is created.')
    else:
        if os.geteuid() != 0:
            raise SystemExit('Run --prepare with sudo.')
        helper = runpy.run_path(str(Path(__file__).with_name('bootstrap-evm-mainnet-vault.py')))
        bootstrap = helper['bootstrap']
        bootstrap.__globals__['NETWORKS'] = ('bsc-mainnet',)
        token = getpass.getpass('Vault administrator token (hidden): ')
        try:
            if not token.strip():
                raise ValueError('Vault administrator token is required.')
            bootstrap(token)
        except Exception as error:
            raise SystemExit('BSC Mainnet Vault setup stopped: ' + str(error)) from None
        finally:
            token = None
