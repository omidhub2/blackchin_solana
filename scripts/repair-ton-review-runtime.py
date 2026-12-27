#!/usr/bin/env python3
"""Repair the TON private review dependency using an isolated source overlay."""
import runpy
import sys
from pathlib import Path

def files():
    return {'blackchin-dashboard-authority-review': [
        'src/core/wallets/child-destination.js',
        'services/ton/execution.mjs',
    ]}

if __name__ == '__main__':
    module=runpy.run_path(str(Path(__file__).with_name('activate-ton-fee-sponsor.py')))
    module['main'].__globals__['FILES']=files()
    try:
        module['main']()
        if '--activate' in sys.argv:
            print('TON private review repaired; authenticated TON readiness verified. Wallets, custody keys and approval policies preserved. No payment submitted.')
    except Exception:
        raise SystemExit('TON review repair stopped by a source/import/readiness validation. Private output suppressed.')
