"""Store the privileged migration URL without exposing it to runtime services."""
import getpass
import os
from pathlib import Path
import stat
from migration_credentials import MIGRATOR_ENV, validate_migrator_url

if getattr(os, 'geteuid', lambda: -1)() != 0:
    raise SystemExit('Run with sudo on the VPS.')
parent = MIGRATOR_ENV.parent
meta = parent.stat()
if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
    raise SystemExit('Root-owned configuration directory without group/other write access required.')
if os.path.lexists(MIGRATOR_ENV):
    raise SystemExit('Migrator configuration already exists. Inspect it with sudoedit; do not overwrite it blindly.')
value = validate_migrator_url(getpass.getpass('Full Mainnet v2 migrator URL (hidden): ').strip())
fd = os.open(MIGRATOR_ENV, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
with os.fdopen(fd, 'w', encoding='utf-8') as stream:
    os.fchown(stream.fileno(), 0, 0)
    os.fchmod(stream.fileno(), 0o600)
    stream.write('MIGRATOR_DATABASE_URL=' + value + '\n')
    stream.flush()
    os.fsync(stream.fileno())
print('Migrator configuration saved: root:root 0600. URL not printed. API service configuration unchanged.')
