"""Verified release + migration 0028 + audited resolution of tenant 1 / request 003.
No signing or new withdrawal. Migrator credentials remain in a root-only child.
"""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from migration_credentials import read_migrator_env

if os.geteuid() != 0 or len(sys.argv) != 4:
    raise SystemExit('Usage: sudo python3 apply-expired-withdrawal-fix.py ARTIFACT COMMIT SHA256')
artifact = Path(sys.argv[1]).resolve(strict=True)
commit, checksum = sys.argv[2:]
if not re.fullmatch(r'[a-f0-9]{40}', commit) or not re.fullmatch(r'[a-f0-9]{64}', checksum):
    raise SystemExit('Invalid release identity.')
with artifact.open('rb') as stream:
    if hashlib.file_digest(stream, 'sha256').hexdigest() != checksum:
        raise SystemExit('Artifact checksum mismatch.')
base = Path('/opt/blackchin-production')
release = base / 'releases' / commit
if release.resolve().parent != (base / 'releases').resolve():
    raise SystemExit('Unexpected release path.')
with tarfile.open(artifact, 'r:gz') as archive:
    member = archive.getmember('./DEPLOYED_COMMIT')
    if member.size > 100 or archive.extractfile(member).read().decode().strip() != commit:
        raise SystemExit('Artifact commit mismatch.')
    if not release.exists():
        release.mkdir(mode=0o755)
        archive.extractall(release, filter='data')
if (release / 'DEPLOYED_COMMIT').read_text().strip() != commit:
    raise SystemExit('Installed release identity mismatch.')
subprocess.run(['chown', '-R', 'root:root', str(release)], check=True)
subprocess.run(['chmod', '-R', 'a+rX', str(release)], check=True)

def resolve(mode):
    subprocess.run(['runuser', '-u', 'blackchin', '--', '/usr/bin/node',
                    '--env-file=/etc/blackchin-production/api.env',
                    str(release / 'scripts/resolve-expired-signed-withdrawal.mjs'),
                    '1', 'withdrawal-20261213-003', mode], cwd=release, check=True)

resolve('--check-only')
migration_code = r'''
import pg from 'pg';
import {getMigrationStatus,runMigrations} from './scripts/migrate.js';
const migrator = new URL(process.env.EXPIRY_FIX_MIGRATOR_URL);
const runtime = new URL(process.env.DATABASE_URL);
if (migrator.hostname !== runtime.hostname || migrator.pathname !== runtime.pathname ||
    migrator.pathname !== '/blackchin_mainnet_v2' || migrator.searchParams.get('sslmode') !== 'verify-full') {
  throw new Error('Migration target does not match runtime');
}
const pool = new pg.Pool({connectionString:migrator.href,max:1,connectionTimeoutMillis:8000});
pool.on('error',()=>{});
try {
  const identity=(await pool.query('SELECT current_user,current_database() AS db')).rows[0];
  if(identity.current_user!=='blackchin_mainnet_migrator'||identity.db!=='blackchin_mainnet_v2')throw new Error('Wrong migrator identity');
  const plan=await getMigrationStatus({pool});
  if(plan.pending.some(row=>row.version!=='0028'))throw new Error('Unexpected pending migrations');
  await runMigrations({pool});
  console.log('Migration 0028 verified; original migration history and runtime privileges preserved.');
}catch{
  console.error('Migration stopped. Inspect the migration target/history; no credentials printed.');
  process.exitCode=1;
}finally{await pool.end();}
'''
environment = os.environ.copy()
environment['EXPIRY_FIX_MIGRATOR_URL'] = read_migrator_env()
subprocess.run(['/usr/bin/node', '--env-file=/etc/blackchin-production/api.env', '--input-type=module', '-'],
               input=migration_code, text=True, cwd=release, env=environment, check=True)
environment.pop('EXPIRY_FIX_MIGRATOR_URL')
subprocess.run(['bash', str(release / 'scripts/update-unified-release.sh'), str(artifact), commit, checksum], check=True)
resolve('--resolve-expired')
print('Expired request 003 resolved with audit evidence; source wallet reservation released. No new transfer sent.')
