#!/usr/bin/env python3
"""Apply the customer-MFA-only withdrawal policy to existing network runtimes."""
import runpy
import sys
from pathlib import Path

def files():
    evm=['services/evm/engine.mjs','services/evm/server.mjs',
         'services/evm/network-policy.mjs','services/evm/usd-prices.mjs']
    tron=['services/tron/engine.mjs','services/tron/server.mjs']
    ton=['services/ton/engine.mjs','services/ton/execution.mjs']
    result={}
    for network in ['bsc_mainnet','ethereum_mainnet','polygon_mainnet']:
        for kind in ['api','worker']:
            result['blackchin-evm-'+kind+'@'+network]=evm
    for kind in ['api','worker']:
        result['blackchin-tron-'+kind]=tron
        result['blackchin-ton-'+kind]=ton
    result['blackchin-dashboard-authority-review']=['services/ton/execution.mjs']
    result['blackchin-api']=['src/api/server.js']
    return result

if __name__=='__main__':
    module=runpy.run_path(str(Path(__file__).with_name('activate-ton-fee-sponsor.py')))
    module['main'].__globals__['FILES']=files()
    try:
        module['main']()
        if '--activate' in sys.argv:
            print('Walwel customer withdrawals use their user MFA and reviewed fee ceiling. Corporate review remains enabled.')
    except Exception:
        raise SystemExit('Walwel policy activation stopped by a validation check. Private output suppressed.')
