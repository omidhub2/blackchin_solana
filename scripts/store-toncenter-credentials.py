#!/usr/bin/env python3
"""Verify TON Mainnet provider identity, then save its key without printing it."""
import getpass
import base64
import json
import os
import re
import urllib.request
import warnings
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('Provider redirects are not accepted.')


def get_json(url, headers=None):
    request = urllib.request.Request(url, headers=headers or {})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=20) as response:
        content = response.read(1024 * 1024 + 1)
        if len(content) > 1024 * 1024:
            raise ValueError('Provider response too large.')
        return json.loads(content)


def main():
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo.')
    root = Path('/etc/blackchin-ton')
    path = root / 'toncenter.env'
    if path.exists() or path.is_symlink():
        raise SystemExit('Existing provider credentials preserved. Inspect before replacing.')
    warnings.simplefilter('error', getpass.GetPassWarning)
    key = getpass.getpass('TON Center Mainnet API key (hidden): ').strip()
    if not re.fullmatch(r'[A-Za-z0-9._-]{16,256}', key):
        raise SystemExit('Invalid API key format.')
    reference = get_json('https://ton.org/global-config.json')
    response = get_json('https://toncenter.com/api/v2/getMasterchainInfo', {'X-API-Key': key})
    result = response.get('result', {})
    expected = reference['validator']['zero_state']['root_hash']
    decoded = base64.b64decode(expected, validate=True)
    last = result.get('last', {})
    if len(decoded) != 32 or base64.b64encode(decoded).decode() != expected:
        raise SystemExit('Invalid Mainnet zerostate reference.')
    if response.get('ok') is not True or result.get('init', {}).get('root_hash') != expected or last.get('workchain') != -1 or type(last.get('seqno')) is not int or last['seqno'] <= 0:
        raise SystemExit('TON Mainnet identity verification failed. Configuration not written.')
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    metadata = root.lstat()
    if root.is_symlink() or metadata.st_uid != 0 or metadata.st_mode & 0o077:
        raise SystemExit('Root-only TON configuration directory required.')
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write('TONCENTER_API_KEY=' + key + '\nTON_ZEROSTATE_ROOT_HASH=' + expected + '\n')
        stream.flush()
        os.fsync(stream.fileno())
    print('TON Mainnet provider verified. Root-only credentials saved. No wallet or payment created.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        raise SystemExit('TON provider setup failed. No API key or private response printed.') from None
