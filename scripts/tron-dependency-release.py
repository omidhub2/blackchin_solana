#!/usr/bin/env python3
"""Stage a pinned dependency tree. Bind it read-only to each affected service."""
import hashlib,io,os,sys,tarfile,subprocess,time,tempfile,json,fcntl
from pathlib import Path
import runpy
digest='9cfb6fb969e7fb4cbdeaa9980636f1424bb0f502b004248d83cc408359ca2d03'
package=Path('/home/blackchin/walwel-build/dist/tron-deps-a85c1ca.tar.gz')
base=Path('/opt/blackchin-tron/releases')
units=['blackchin-tron-signer','blackchin-dashboard-authority-review','blackchin-tron-api','blackchin-tron-worker']
def run(*args):
    return subprocess.check_output(args,stderr=subprocess.DEVNULL,text=True,timeout=100).strip()
def prop(unit,key):
    return run('systemctl','show',unit,'-p',key,'--value')
def check(ok):
    if not ok:raise RuntimeError('check failed')
def main():
    check(sys.argv[1:] in ([],['--activate']))
    if '--activate' in sys.argv:
        check(os.geteuid()==0)
        lock=open('/run/blackchin-tron-http.lock','a')
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    data=package.read_bytes()
    check(hashlib.sha256(data).hexdigest()==digest)
    paths={}
    for unit in units:
        wd=Path(prop(unit,'WorkingDirectory')).resolve(strict=True)
        check(wd.parent in [base,Path('/opt/blackchin-production/releases')])
        path=wd/'services/tron/node_modules'
        check(path.resolve(strict=True)==path and path.stat().st_uid==0)
        check(json.loads((path/'axios/package.json').read_text())['version']=='1.20.0')
        check(prop(unit,'ActiveState')=='active')
        paths[unit]=path
    with tempfile.TemporaryDirectory(dir=base if '--activate' in sys.argv else None) as stage:
        with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
            check(all(m.isfile() and m.name.startswith('node_modules/') and '..' not in Path(m.name).parts for m in archive))
            archive.extractall(stage,filter='data')
        modules=Path(stage)/'node_modules'
        check(json.loads((modules/'axios/package.json').read_text())['version']=='1.23.0')
        print('TRON dependency package and four service paths verified.',flush=True)
        if '--activate' not in sys.argv:return
        check(os.geteuid()==0)
        health=runpy.run_path(str(Path(__file__).with_name('release-defense-check.py')))['health']
        def ready():
            for n in ('tron','ton','bsc','ethereum','polygon'):
                result=health(n+'-mainnet')
                check(result.get('ready') is True and result.get('executionReady') is True)
        ready()
        modules.chmod(0o755)
        for entry in modules.rglob('*'):
            entry.chmod(0o755 if entry.is_dir() else 0o644)
        target=base/('tron-http-'+Path(stage).name)
        modules.rename(target)
    restarted=False
    drops=[]
    try:
        for unit,path in paths.items():
            drop=Path('/etc/systemd/system')/(unit+'.service.d')/'zzzzzzzzzzzzzzzz-tron-http.conf'
            drop.parent.mkdir(exist_ok=True)
            with drop.open('x') as out:
                drops.append(drop)
                out.write(f'[Service]\nBindReadOnlyPaths={target}:{path}\n')
        run('systemctl','daemon-reload')
        restarted=True
        run('systemctl','restart',*units)
        time.sleep(10)
        for i in range(60):
            try:
                for unit,path in paths.items():
                    pid=int(prop(unit,'MainPID'))
                    check(pid>0 and prop(unit,'ActiveState')=='active')
                    check((Path('/proc')/str(pid)/'root'/path.relative_to('/')).samefile(target))
                ready()
                print('Four isolated mounts and five network readiness checks passed.')
                return
            except Exception:
                if i==59:raise
                time.sleep(3)
    except BaseException:
        for drop in drops:drop.unlink(missing_ok=True)
        run('systemctl','daemon-reload')
        if restarted:run('systemctl','restart',*units)
        print('Previous mounts restored. Verify readiness.')
        raise
if __name__=='__main__':
    try:main()
    except Exception as exc:raise SystemExit('TRON dependency deployment stopped: '+type(exc).__name__)
