#!/usr/bin/env python3
"""Install the same-HD Child 0 destination rule without changing wallets or policies."""
import runpy
import sys
from pathlib import Path

SHARED = 'src/core/wallets/child-destination.js'
def files():
    result = {}
    for network in ['bsc_mainnet', 'ethereum_mainnet', 'polygon_mainnet']:
        for kind in ['api', 'worker', 'signer']:
            result['blackchin-evm-' + kind + '@' + network] = [SHARED, 'services/evm/' + ('signer.mjs' if kind == 'signer' else 'engine.mjs')]
    for kind in ['api', 'worker', 'signer']:
        result['blackchin-tron-' + kind] = [SHARED, 'services/tron/' + ('signer.mjs' if kind == 'signer' else 'engine.mjs')]
        result['blackchin-ton-' + kind] = [SHARED, 'services/ton/wallet.mjs'] + ([] if kind == 'signer' else ['services/ton/engine.mjs', 'services/ton/execution.mjs'])
    result['blackchin-dashboard-authority-review'] = [SHARED, 'services/ton/execution.mjs']
    result['blackchin-api'] = [SHARED, 'src/core/withdrawals/tenant-withdrawal.service.js', 'src/core/withdrawals/withdrawal.service.js']
    result['walwel-api'] = [SHARED, 'apps/walwel/server/child-destination.mjs', 'apps/walwel/server/wallets.mjs', 'apps/walwel/server/multichain.mjs']
    return result

if __name__ == '__main__':
    module = runpy.run_path(str(Path(__file__).with_name('activate-ton-fee-sponsor.py')))
    module['main'].__globals__['FILES'] = files()
    try:
        module['main']()
        if '--activate' in sys.argv:
            print('HD Children 1+ can send only to their own Child 0. Child 0 can send externally. Wallet identities and balances preserved. User MFA and corporate review unchanged.')
    except Exception:
        raise SystemExit('Child 0 routing activation stopped by a validation check. Private output suppressed.')
