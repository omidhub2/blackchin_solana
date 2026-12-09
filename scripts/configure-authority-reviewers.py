"""Run as root on the VPS. Creates NEW independent reviewer credentials only."""
import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
from urllib.parse import quote, urlencode

target = Path('/etc/blackchin-authority-review/users.json')
if os.geteuid() != 0:
    raise SystemExit('Run with sudo python3.')
if target.exists():
    raise SystemExit('Reviewer file already exists; refusing to overwrite credentials.')
os.umask(0o077)
target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
users = []
for index in (1, 2):
    username = input(f'Admin {index} username: ').strip()
    if not username or len(username) > 100 or any(u['username'] == username for u in users):
        raise SystemExit('Use two different usernames, each at most 100 characters.')
    password = getpass.getpass(f'{username} NEW Authority password: ')
    if len(password) < 12 or password != getpass.getpass('Confirm password: '):
        raise SystemExit('Passwords must match and contain at least 12 characters.')
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1, dklen=64)
    password_hash = '$'.join(['scrypt','16384','8','1',base64.b64encode(salt).decode(),base64.b64encode(derived).decode()])
    seed = base64.b32encode(secrets.token_bytes(20)).decode()
    uri = 'otpauth://totp/' + quote('Blackchin Authority:' + username, safe='') + '?' + urlencode({'secret':seed,'issuer':'Blackchin Authority'})
    if shutil.which('qrencode'):
        subprocess.run(['qrencode','-t','ANSIUTF8'],input=uri.encode(),check=True)
    else:
        print('Authenticator enrollment URI:', uri)
    # Verify local possession without saving an enrollment file elsewhere.
    import hmac, struct, time
    code = getpass.getpass('Current six-digit Authenticator code: ')
    valid = False
    for offset in (-1,0,1):
        counter = int(time.time() // 30) + offset
        mac = hmac.new(base64.b32decode(seed), struct.pack('>Q',counter),'sha1').digest()
        start = mac[-1] & 15
        expected = str((int.from_bytes(mac[start:start+4],'big') & 0x7fffffff) % 1000000).zfill(6)
        valid |= hmac.compare_digest(code,expected)
    if not valid:
        raise SystemExit('MFA verification failed. No credentials were saved.')
    users.append({'role':'second_approver' if index == 2 else 'viewer','username':username,'passwordHash':password_hash,'totpSecret':seed})
with target.open('x',encoding='utf-8') as handle:
    json.dump(users,handle)
print('Authority viewer and designated second approver created. Passwords were not printed.')
