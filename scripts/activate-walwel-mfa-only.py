#!/usr/bin/env python3
"""Enforce customer-MFA-only transfers across Walwel's six Mainnet networks."""
import hmac
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys


def files():
    return {
        'blackchin-api': ['src/core/services.js', 'src/api/server.js'],
        'blackchin-authority': ['src/infrastructure/security/authority-service.js'],
        'blackchin-dashboard-authority-review': [
            'src/infrastructure/security/walwel-transfer-proof.js',
            'services/evm/authority.mjs', 'services/tron/authority.mjs', 'services/ton/authority.mjs',
        ],
    }


def service_environment(unit):
    pid=subprocess.check_output(['systemctl','show',unit,'-p','MainPID','--value'],text=True,timeout=10).strip()
    if not pid.isdecimal() or pid=='0':raise RuntimeError('SERVICE_NOT_RUNNING')
    return dict(item.split(b'=',1) for item in (Path('/proc')/pid/'environ').read_bytes().split(b'\0') if b'=' in item)


def value(environment,name):
    return environment.get(name.encode(),b'').decode()


def protected_bytes(path,limit=1048576):
    candidate=Path(path);metadata=candidate.lstat()
    if candidate.is_symlink() or not stat.S_ISREG(metadata.st_mode) or metadata.st_mode&0o007 or metadata.st_size>limit:
        raise RuntimeError('PROTECTED_PROFILE_REQUIRED')
    return candidate.read_bytes()


def proof_key(path):
    data=protected_bytes(path,128).strip()
    if not re.fullmatch(rb'[a-fA-F0-9]{64}',data):raise RuntimeError('INVALID_EXISTING_PROOF_KEY')
    return bytes.fromhex(data.decode())


def verify_profiles():
    customer=service_environment('walwel-api');core=service_environment('blackchin-api')
    solana=service_environment('blackchin-authority');review=service_environment('blackchin-dashboard-authority-review')
    tenant=value(customer,'WALWEL_TENANT_ID')
    if not re.fullmatch('[1-9][0-9]*',tenant) or any(value(env,'WALWEL_TENANT_ID')!=tenant for env in [core,solana]):
        raise RuntimeError('WALWEL_TENANT_PROFILE_MISMATCH')
    if value(core,'WALLET_SIGNING_MODE')!='remote' or value(customer,'WALWEL_NETWORK')!='mainnet-beta' or value(solana,'AUTHORITY_SOLANA_NETWORK')!='mainnet-beta':
        raise RuntimeError('MAINNET_REMOTE_CUSTODY_REQUIRED')
    customer_key=proof_key(value(customer,'WALWEL_AUTHORITY_PROOF_KEY_FILE'))
    if not hmac.compare_digest(customer_key,proof_key(value(solana,'WALWEL_AUTHORITY_PROOF_KEY_FILE'))):
        raise RuntimeError('SOLANA_CUSTOMER_PROOF_MISMATCH')
    expected={'EVM_REVIEW_CONFIG_FILE':{'bsc-mainnet','ethereum-mainnet','polygon-mainnet'},
              'TRON_REVIEW_CONFIG_FILE':{'tron-mainnet'},'TON_REVIEW_CONFIG_FILE':{'ton-mainnet'}}
    networks={'solana-mainnet'}
    for name,wanted in expected.items():
        profile=json.loads(protected_bytes(value(review,name)))
        entries={entry.get('networkId'):entry for entry in profile.get('networks',[])}
        for network in wanted:
            entry=entries.get(network)
            if not entry or str(entry.get('walwelTransferTenantId'))!=tenant:
                raise RuntimeError('NETWORK_CUSTOMER_PROFILE_MISMATCH')
            if not hmac.compare_digest(customer_key,proof_key(entry.get('walwelTransferProofKeyFile',''))):
                raise RuntimeError('NETWORK_CUSTOMER_PROOF_MISMATCH')
            networks.add(network)
    print(json.dumps({'check':'existing_customer_mfa_profiles','ok':True,'networks':sorted(networks),'noKeysChanged':True}),flush=True)


if __name__=='__main__':
    try:
        if '--activate' in sys.argv:
            if os.geteuid()!=0:raise RuntimeError('SUDO_REQUIRED')
            verify_profiles()
        module=runpy.run_path(str(Path(__file__).with_name('activate-ton-fee-sponsor.py')))
        module['main'].__globals__['FILES']=files()
        module['main']()
        if '--activate' in sys.argv:
            print('Walwel customer MFA-only transfer authorization active for Solana, BSC, Ethereum, TRON, Polygon and TON. Corporate review preserved. No new transfer request created.')
    except Exception as error:
        code=str(error) if re.fullmatch('[A-Z_]{3,80}',str(error)) else 'VALIDATION_OR_SERVICE_CHECK_FAILED'
        raise SystemExit('Walwel MFA activation stopped: '+code+'. No private output printed.')
