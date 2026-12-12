"""One-time service configuration. Reuses existing dashboard users and MFA."""
import getpass
import os
from pathlib import Path
import subprocess

if os.geteuid() != 0:
    raise SystemExit('Run with sudo.')
release = Path(__file__).resolve().parent.parent
if not str(release).startswith('/opt/blackchin-production/releases/'):
    raise SystemExit('Run the script from the verified root-owned production release.')
if (Path('/etc/blackchin-authority-review') / 'dashboard-database.json').exists():
    raise SystemExit('Unified identity connection already exists. Do not replace service credentials.')
email = input('Existing second dashboard administrator email: ').strip().lower()
url = getpass.getpass('One-time mainnet_v2 migrator URL (verify-full; hidden): ')
environment = os.environ.copy()
environment['REVIEW_SETUP_MIGRATOR_URL'] = url
environment['REVIEW_SETUP_SECOND_EMAIL'] = email
result = subprocess.run(['/usr/bin/node', str(release / 'scripts/configure-unified-review.mjs')],
                        cwd=release, env=environment)
raise SystemExit(result.returncode)
