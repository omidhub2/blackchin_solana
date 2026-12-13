"""Root-only migrator configuration; never source this file into the API."""
import getpass
import os
from pathlib import Path
import stat
from urllib.parse import urlsplit, parse_qs, unquote

MIGRATOR_ENV = Path('/etc/blackchin-production/migrator.env')

def validate_migrator_url(value):
    try:
        url = urlsplit(value)
        valid = (isinstance(value, str) and len(value) <= 8192 and not any(char in value for char in '\r\n\0')
                 and url.scheme in ('postgres', 'postgresql') and url.hostname
                 and '-pooler' not in url.hostname and url.path == '/blackchin_mainnet_v2'
                 and unquote(url.username or '') == 'blackchin_mainnet_migrator'
                 and bool(url.password) and not url.fragment
                 and parse_qs(url.query).get('sslmode') == ['verify-full'])
        if not valid:
            raise ValueError()
    except Exception:
        raise ValueError('Direct Mainnet v2 migrator URL with sslmode=verify-full required.') from None
    return value

def validate_private_metadata(meta):
    if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_gid != 0 or meta.st_mode & 0o077 or meta.st_size > 16384:
        raise ValueError('Migrator configuration must be a root:root private regular file (0600).')

def read_migrator_env(path=MIGRATOR_ENV):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
    try:
        validate_private_metadata(os.fstat(fd))
        with os.fdopen(fd, 'r', encoding='utf-8') as stream:
            fd = None
            lines = [line.strip() for line in stream.read(16385).splitlines() if line.strip() and not line.lstrip().startswith('#')]
        if len(lines) != 1 or not lines[0].startswith('MIGRATOR_DATABASE_URL='):
            raise ValueError('Migrator configuration must contain exactly one MIGRATOR_DATABASE_URL entry.')
        return validate_migrator_url(lines[0].partition('=')[2])
    finally:
        if fd is not None:
            os.close(fd)

def load_migrator_url():
    try:
        value = read_migrator_env()
    except FileNotFoundError:
        return validate_migrator_url(getpass.getpass('Mainnet v2 migrator URL (verify-full; hidden): ').strip())
    print('Using protected migrator configuration: ' + str(MIGRATOR_ENV), flush=True)
    return value
