#!/usr/bin/env python3
import json
from exchange_networks import load_config,inspect
try:
    print(json.dumps(inspect(load_config()),ensure_ascii=False,indent=2))
    print('Network/root metadata inspected. No HD, Child, payment or configuration changed; no credential printed.')
except Exception as error:
    raise SystemExit('Network inspection stopped: '+type(error).__name__+'. No private response or credentials printed.')
