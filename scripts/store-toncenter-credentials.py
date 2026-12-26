#!/usr/bin/env python3
"""Verify TON Mainnet provider identity, then save its key without printing it."""
import getpass
import base64
import json
import os
import re
import urllib.request
import urllib.error
import warnings
from pathlib import Path


MAINNET_REFERENCE_URL = 'https://ton-blockchain.github.io/global.config.json'


class ProviderSetupError(Exception):
    """Safe stage/status only; never include provider bodies or credentials."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('Provider redirects are not accepted.')


def get_json(url, headers=None):
    request = urllib.request.Request(url, headers=headers or {})
    stage = 'TONCENTER_AUTH' if headers else 'MAINNET_REFERENCE'
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=20) as response:
            content = response.read(1024 * 1024 + 1)
            if len(content) > 1024 * 1024:
                raise ProviderSetupError(stage + '_RESPONSE_TOO_LARGE')
            return json.loads(content)
    except urllib.error.HTTPError as error:
        raise ProviderSetupError(stage + '_HTTP_' + str(error.code)) from None
    except (urllib.error.URLError, TimeoutError):
        raise ProviderSetupError(stage + '_CONNECTION_FAILED') from None
    except (ValueError, UnicodeError):
        raise ProviderSetupError(stage + '_INVALID_RESPONSE') from None


def main():
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo.')
    root = Path('/etc/blackchin-ton')
    path = root / 'toncenter.env'
    if path.exists() or path.is_symlink():
        raise SystemExit('Existing provider credentials preserved. Inspect before replacing.')
    reference = get_json(MAINNET_REFERENCE_URL)
    warnings.simplefilter('error', getpass.GetPassWarning)
    key = getpass.getpass('TON Center Mainnet API key (hidden): ').strip()
    if not re.fullmatch(r'[A-Za-z0-9._-]{16,256}', key):
        raise SystemExit('Invalid API key format.')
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
    except ProviderSetupError as error:
        raise SystemExit('TON provider setup failed: ' + str(error) + '. No key or response printed.') from None
    except Exception:
        raise SystemExit('TON provider setup failed. No API key or private response printed.') from None
