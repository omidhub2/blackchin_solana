#!/usr/bin/env python3
"""Install customer-only SOL policy handling without modifying database policies."""
import os
from pathlib import Path
import re
import runpy
import sys


def files():
    return {'blackchin-api':['src/core/withdrawals/tenant-withdrawal-policy.service.js']}


if __name__=='__main__':
    try:
        directory=Path(__file__).parent
        if '--activate' in sys.argv:
            if os.geteuid()!=0:raise RuntimeError('SUDO_REQUIRED')
            runpy.run_path(str(directory/'activate-walwel-mfa-only.py'))['verify_profiles']()
        module=runpy.run_path(str(directory/'activate-ton-fee-sponsor.py'))
        module['main'].__globals__['FILES']=files()
        module['main']()
        if '--activate' in sys.argv:
            print('Walwel SOL customer policy active. Exact approvals, private user-MFA proof and replay protection preserved. Corporate policies unchanged. No new transfer request created.')
    except Exception as error:
        code=str(error) if re.fullmatch('[A-Z_]{3,80}',str(error)) else 'VALIDATION_OR_SERVICE_CHECK_FAILED'
        raise SystemExit('Walwel SOL policy activation stopped: '+code+'. No private output printed.')
