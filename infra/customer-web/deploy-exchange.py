#!/usr/bin/env python3
import os,subprocess,sys
from pathlib import Path
if os.geteuid()!=0:raise SystemExit('Run with sudo.')
source=Path(sys.argv[1]).resolve(strict=True)
scripts=source/'infra/customer-web'
subprocess.run(['python3',str(scripts/'prepare-exchange.py'),str(source)],check=True)
subprocess.run(['python3',str(scripts/'activate.py'),str(source)],check=True)
print('Independent Exchange login and core connection deployed. No HD, Child or payment created by deployment.')
