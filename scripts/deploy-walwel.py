"""Initial Walwel activation alongside the existing unified corporate core.
Preserves custody keys, company policies, accounts, MFA and migration history.
No payment is submitted. New Walwel withdrawals start frozen for dashboard setup.
"""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import tarfile
import time

def run(*args, **options):
    return subprocess.run(list(args), check=True, **options)

def output(*args):
    return run(*args, capture_output=True, text=True).stdout.strip()

def write(path, value, mode=0o644, uid=0, gid=0):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_symlink():
        raise RuntimeError('Refusing symlink configuration: '+str(path))
    temporary = path.with_name(path.name+'.walwel-'+str(os.getpid()))
    with temporary.open('x') as stream:
        os.chmod(temporary, mode)
        stream.write(value)
        stream.flush()
        os.fsync(stream.fileno())
    os.chown(temporary, uid, gid)
    temporary.replace(path)

if os.geteuid()!=0 or len(sys.argv)!=4:
    raise SystemExit('Usage: sudo python3 deploy-walwel.py ARTIFACT COMMIT SHA256')
artifact=Path(sys.argv[1]).resolve(strict=True)
commit,checksum=sys.argv[2:]
if not re.fullmatch('[a-f0-9]{40}',commit) or not re.fullmatch('[a-f0-9]{64}',checksum):
    raise SystemExit('Invalid artifact identity.')
with artifact.open('rb') as stream:
    if hashlib.file_digest(stream,'sha256').hexdigest()!=checksum:
        raise SystemExit('Artifact checksum mismatch.')
if subprocess.run(['systemctl','is-active','--quiet','walwel-api']).returncode==0:
    raise SystemExit('Walwel is already active. Use a routine reviewed update, not initial activation.')
base=Path('/opt/blackchin-production')
previous=(base/'current').resolve(strict=True)
if previous.parent!=(base/'releases').resolve() or not (previous/'DEPLOYED_COMMIT').is_file():
    raise SystemExit('Existing unified core release required.')
release=base/'releases'/commit
if release.resolve().parent!=(base/'releases').resolve():
    raise SystemExit('Invalid release path.')
with tarfile.open(artifact,'r:gz') as archive:
    member=archive.getmember('./DEPLOYED_COMMIT')
    if member.size>100 or archive.extractfile(member).read().decode().strip()!=commit:
        raise SystemExit('Artifact commit mismatch.')
    if not release.exists():
        release.mkdir(mode=0o755)
        archive.extractall(release,filter='data')
if (release/'DEPLOYED_COMMIT').read_text().strip()!=commit:
    raise SystemExit('Existing release mismatch.')
for file in ['apps/walwel/.next/BUILD_ID','apps/wallet-web/.next/BUILD_ID','src/core/withdrawals/automatic-expiry.service.js',
             'src/infrastructure/database/dashboard-notifications.repository.js']:
    if not (release/file).is_file(): raise SystemExit('Incomplete integrated release.')
run('chown','-R','root:root',str(release))
run('chmod','-R','a+rX',str(release))
for user in ['walwel-api','walwel-web']:
    if subprocess.run(['id','-u',user],capture_output=True).returncode:
        run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin',user)
proof=Path('/etc/walwel/authority-proof.key')
account=pwd.getpwnam('walwel-api')
if proof.is_symlink() or not proof.is_file():raise SystemExit('Existing Walwel proof key required; do not generate replacements.')
os.chown(proof,account.pw_uid,account.pw_gid)
os.chmod(proof,0o600)
checker=str(release/'infra/walwel/check-config.mjs')
state=json.loads(output('/usr/bin/node',checker,'--inspect'))
backup=Path('/var/backups/blackchin/walwel-activation-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime()))
backup.mkdir(parents=True,mode=0o700)
shutil.copy2('/etc/walwel/api.env',backup/'walwel-api.env.before')
os.chmod(backup/'walwel-api.env.before',0o600)
if not state['tenantConfigured']:
    run('/usr/bin/node',str(release/'infra/walwel/provision-tenant.mjs'))
    state=json.loads(output('/usr/bin/node',checker,'--inspect'))
if not state['tenantConfigured'] or state['tenantId']=='1':raise SystemExit('A dedicated non-corporate Walwel tenant is required.')
tenant=state['tenantId']
authority_user=output('systemctl','show','blackchin-authority','-p','User','--value')
if not authority_user or authority_user=='root':raise SystemExit('Dedicated Authority service user required.')
authority=pwd.getpwnam(authority_user)
destination=Path('/etc/blackchin-authority/walwel-proof.key')
proof_text=proof.read_text().strip()
if destination.is_symlink():raise SystemExit('Unexpected Authority key symlink.')
if destination.exists() and destination.read_text().strip()!=proof_text:
    raise SystemExit('Existing Authority proof key differs. Stop instead of rotating it.')
write(destination,proof_text+'\n',0o600,authority.pw_uid,authority.pw_gid)
run('runuser','-u','postgres','--','psql','-X','-v','ON_ERROR_STOP=1','-d','blackchin_authority_mainnet',
    '-f',str(release/'apps/walwel/server/authority-schema.sql'))
configs={
    Path('/etc/blackchin-production/walwel.env'):(f'WALWEL_TENANT_ID={tenant}\n',0o640,pwd.getpwnam('blackchin').pw_gid),
    Path('/etc/blackchin-authority/walwel.env'):(f'WALWEL_TENANT_ID={tenant}\nWALWEL_AUTHORITY_PROOF_KEY_FILE={destination}\nWALWEL_AUTHORITY_ONLY=false\n',0o640,authority.pw_gid),
    Path('/etc/systemd/system/blackchin-api.service.d/92-walwel.conf'):('[Service]\nEnvironmentFile=/etc/blackchin-production/walwel.env\n',0o644,0),
    Path('/etc/systemd/system/blackchin-authority.service.d/92-walwel.conf'):('[Service]\nEnvironmentFile=/etc/blackchin-authority/walwel.env\n',0o644,0)
}
saved={path:path.read_bytes() if path.exists() else None for path in configs}
try:
    for path,(value,mode,gid) in configs.items():write(path,value,mode,gid=gid)
    run('systemctl','daemon-reload')
    run('bash',str(release/'scripts/update-unified-release.sh'),str(artifact),commit,checksum)
    # The core identity check proves this credential cannot resolve corporate tenant 1.
    run('/usr/bin/node',checker,'--enable')
    run('bash',str(release/'infra/walwel/install-services.sh'),str(artifact),checksum)
except BaseException:
    print('Activation failed; restoring corporate release/configuration. Walwel credentials are preserved for inspection.',file=sys.stderr)
    subprocess.run(['/usr/bin/node',checker,'--close'])
    subprocess.run(['systemctl','stop','walwel-api','walwel-web'])
    for path,original in saved.items():
        if original is None:
            path.unlink(missing_ok=True)
        else:
            _,mode,gid=configs[path]
            write(path,original.decode(),mode,gid=gid)
    temporary=base/('current.walwel-rollback.'+str(os.getpid()))
    temporary.symlink_to(previous)
    temporary.replace(base/'current')
    subprocess.run(['systemctl','daemon-reload'])
    subprocess.run(['systemctl','restart','blackchin-dashboard-authority-review','blackchin-authority','blackchin-api','blackchin-web'])
    raise
print('Walwel activated: https://91.239.211.189:9443')
print('Register your account, save the recovery kit, enroll Authenticator, then create an empty wallet.')
print('The dedicated Walwel withdrawal policy remains frozen until the second administrator configures/unfreezes it in Security.')
print('No payment submitted. Corporate wallet identities, policies and MFA were preserved.')
