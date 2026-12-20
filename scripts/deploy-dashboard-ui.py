"""Deploy only the dashboard UI with a verified artifact and automatic rollback."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request
from multi_core_release import current_release, extract_artifact, tree_hashes

DROP=Path('/etc/systemd/system/blackchin-web.service.d/98-dashboard-ui.conf')
BASE=Path('/opt/blackchin-production')


def run(*args,**kwargs):return subprocess.run(args,check=True,cwd='/',**kwargs)


def wait(url):
    for _ in range(40):
        try:
            with urllib.request.urlopen(url,timeout=4) as response:
                if response.status==200:return
        except Exception:pass
        time.sleep(1)
    raise RuntimeError('Dashboard readiness failed.')


def main(args):
    if not args.activate:
        print('Plan: verify UI-only artifact and restart only blackchin-web; core/runtime configuration stays unchanged.')
        return
    if os.geteuid()!=0:raise SystemExit('Run --activate with sudo.')
    if not re.fullmatch('[a-f0-9]{40}',args.commit) or not re.fullmatch('[a-f0-9]{64}',args.sha256):raise RuntimeError('Exact artifact identity required.')
    descriptor=os.open('/run/lock/blackchin-dashboard-ui.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(descriptor).st_uid!=0 or os.fstat(descriptor).st_mode&0o077:raise RuntimeError('Unsafe lock.')
    fcntl.flock(descriptor,fcntl.LOCK_EX|fcntl.LOCK_NB)
    previous=current_release(BASE)
    root=BASE/'web-releases'
    if root.is_symlink():raise RuntimeError('Unexpected UI release directory.')
    root.mkdir(mode=0o755,exist_ok=True)
    target=root/args.commit
    if target.exists() or target.is_symlink():raise RuntimeError('Existing UI release preserved.')
    old=None
    if DROP.exists() or DROP.is_symlink():
        if DROP.is_symlink() or DROP.stat().st_uid!=0 or DROP.stat().st_mode&0o022:raise RuntimeError('Unsafe existing service override.')
        old=DROP.read_bytes()
    for unit in ('blackchin-web','blackchin-api','blackchin-dashboard-authority-review'):
        run('systemctl','is-active','--quiet',unit)
    with tempfile.TemporaryDirectory(prefix='.dashboard-ui-',dir=root) as temporary:
        staged=Path(temporary)/'web';staged.mkdir(mode=0o755)
        with tempfile.TemporaryFile(dir=temporary) as snapshot:
            with Path(args.artifact).open('rb') as original:shutil.copyfileobj(original,snapshot)
            snapshot.seek(0)
            if hashlib.file_digest(snapshot,'sha256').hexdigest()!=args.sha256:raise RuntimeError('UI checksum mismatch.')
            snapshot.seek(0);extract_artifact(snapshot,staged)
        metadata=json.loads((staged/'UI_BUILD.json').read_text())
        if metadata['commit']!=args.commit or metadata['base']!=str(previous) or not(staged/'.next/BUILD_ID').is_file():raise RuntimeError('UI build/base mismatch.')
        allowed={'components/app-shell.tsx','components/network-protocol.ts','components/evm-dashboard.tsx','components/evm-presentation.tsx','components/evm-operations.tsx','components/evm-chain.tsx','components/evm-tokens.tsx','components/evm-platform.tsx','components/evm-security.tsx','components/security-workspace.tsx','app/(dashboard)/security/page.tsx'}
        for directory in ('app','components','lib'):
            a,b=tree_hashes(previous/'apps/wallet-web',directory),tree_hashes(staged,directory)
            if {p for p in a.keys()|b.keys() if a.get(p)!=b.get(p)}-allowed:raise RuntimeError('Unexpected shared/Solana page change.')
        for name in ('package.json','package-lock.json','next.config.ts','tailwind.config.ts','postcss.config.js'):
            if (previous/'apps/wallet-web'/name).exists() and (staged/name).read_bytes()!=(previous/'apps/wallet-web'/name).read_bytes():raise RuntimeError('Dashboard dependencies or routing changed.')
        (staged/'node_modules').symlink_to(previous/'apps/wallet-web/node_modules',target_is_directory=True)
        for path in [staged,*staged.rglob('*')]:
            if not path.is_symlink():path.chmod(0o755 if path.is_dir() else 0o644)
        cache=staged/'.next/cache';cache.mkdir(parents=True,exist_ok=True)
        account=pwd.getpwnam('blackchin-web');os.chown(cache,account.pw_uid,account.pw_gid);cache.chmod(0o750)
        staged.rename(target)
    def write(data):
        DROP.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
        temporary=DROP.with_name(DROP.name+'.tmp-'+str(os.getpid()))
        fd=os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
        with os.fdopen(fd,'wb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
        temporary.replace(DROP)
    try:
        write(('[Service]\nWorkingDirectory='+str(target)+'\nReadWritePaths=\nReadWritePaths='+str(target/'.next/cache')+'\n').encode())
        run('systemctl','daemon-reload');run('systemctl','restart','blackchin-web',timeout=60)
        wait('http://127.0.0.1:3001/login');wait('https://91.239.211.189/login')
        actual=run('systemctl','show','blackchin-web','-p','WorkingDirectory','--value',capture_output=True,text=True).stdout.strip()
        if Path(actual).resolve()!=target:raise RuntimeError('Dashboard service override not applied.')
        if (BASE/'current').resolve()!=previous:raise RuntimeError('Unexpected concurrent core release change.')
        run('systemctl','is-active','--quiet','blackchin-api','blackchin-dashboard-authority-review')
        print('EVM dashboard UI deployed. Local/HTTPS dashboard HTTP 200.')
        print('UI deployment preserved backend services, databases, keys and transfer policies.')
    except BaseException:
        if old is None:DROP.unlink(missing_ok=True)
        else:write(old)
        run('systemctl','daemon-reload');run('systemctl','restart','blackchin-web',timeout=60)
        print('UI deployment failed. Previous dashboard service configuration restored.')
        raise


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('artifact');parser.add_argument('commit');parser.add_argument('sha256');parser.add_argument('--activate',action='store_true');args=parser.parse_args()
    try:main(args)
    except Exception as error:raise SystemExit('UI deployment stopped: '+str(error)) from None
