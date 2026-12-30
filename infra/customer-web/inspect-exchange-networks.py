#!/usr/bin/env python3
import argparse,json
from exchange_networks import load_config,inspect,wallet_owner_roots
try:
    parser=argparse.ArgumentParser();parser.add_argument('--wallet-owner-email');args=parser.parse_args()
    config=load_config();report=inspect(config)
    if args.wallet_owner_email:report['walletOwnerRoots']=wallet_owner_roots(config,report,args.wallet_owner_email)
    print(json.dumps(report,ensure_ascii=False,indent=2))
    print('Network/root metadata inspected. No HD, Child, payment or configuration changed; no credential printed.')
except Exception as error:
    raise SystemExit('Network inspection stopped: '+type(error).__name__+'. No private response or credentials printed.')
