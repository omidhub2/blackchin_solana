#!/usr/bin/env python3
"""Shared RPC and private-file helpers for EVM Mainnet provisioning."""
import json
import os
import pwd
import subprocess
import urllib.request


def run(*args, **kwargs):
    return subprocess.run(args, check=True, cwd='/', **kwargs)


def rpc(url, method, params=None):
    body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or []}).encode()
    req = urllib.request.Request(url, data=body, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            data = json.load(response)
        if data.get('error') or data.get('id') != 1:
            raise ValueError()
        return data['result']
    except Exception:
        raise RuntimeError('EVM RPC preflight failed: ' + method) from None


def directory(path, group):
    path.mkdir(mode=0o750)
    os.chown(path, 0, pwd.getpwnam(group).pw_gid)


def save(path, value, group):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o640)
    with os.fdopen(fd, 'w') as stream:
        stream.write(value)
    os.chown(path, 0, pwd.getpwnam(group).pw_gid)

