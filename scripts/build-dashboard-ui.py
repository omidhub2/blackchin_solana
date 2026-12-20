"""Build only the corporate dashboard; preserve backend and private identity runtimes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from multi_core_release import current_release, extract_artifact, sha256, tree_hashes, verify_dependencies


def run(*args,**kwargs):return subprocess.run(args,check=True,**kwargs)


def main():
    if os.geteuid()==0 or os.name!='posix':raise SystemExit('Build on Linux as an unprivileged user.')
    repo=Path(run('git','rev-parse','--show-toplevel',capture_output=True,text=True).stdout.strip())
    if run('git','status','--porcelain','--untracked-files=normal',capture_output=True,text=True).stdout.strip():raise RuntimeError('Local changes preserved.')
    commit=run('git','rev-parse','HEAD',capture_output=True,text=True).stdout.strip()
    previous=current_release(Path('/opt/blackchin-production'))
    artifact=repo/'dist'/('dashboard-ui-'+commit+'.tar.gz')
    if artifact.exists():raise RuntimeError('Existing artifact preserved.')
    with tempfile.TemporaryDirectory(prefix='evm-ui-build-') as temporary:
        workspace=Path(temporary);archive=workspace/'source.tar.gz';source=workspace/'source';source.mkdir()
        run('git','archive','--format=tar.gz','--output='+str(archive),commit,'apps/wallet-web','package.json','package-lock.json')
        extract_artifact(archive,source)
        verify_dependencies(source,previous,'apps/wallet-web')
        allowed={'apps/wallet-web/components/app-shell.tsx','apps/wallet-web/components/network-protocol.ts','apps/wallet-web/components/evm-dashboard.tsx','apps/wallet-web/components/evm-presentation.tsx','apps/wallet-web/components/evm-operations.tsx','apps/wallet-web/components/evm-chain.tsx','apps/wallet-web/components/evm-tokens.tsx','apps/wallet-web/components/evm-platform.tsx','apps/wallet-web/components/evm-security.tsx','apps/wallet-web/components/security-workspace.tsx','apps/wallet-web/app/(dashboard)/security/page.tsx'}
        for directory in ('apps/wallet-web/app','apps/wallet-web/components','apps/wallet-web/lib'):
            old,new=tree_hashes(previous,directory),tree_hashes(source,directory)
            if {p for p in old.keys()|new.keys() if old.get(p)!=new.get(p)}-allowed:raise RuntimeError('Unexpected shared/Solana UI source change.')
        app=source/'apps/wallet-web';modules=app/'node_modules'
        shutil.copytree(previous/'apps/wallet-web/node_modules',modules,symlinks=True)
        try:
            run('npm','run','typecheck',cwd=app)
            run('npm','run','build',cwd=app,env={**os.environ,'NEXT_TELEMETRY_DISABLED':'1','BLACKCHIN_API_URL':'http://127.0.0.1:3000','AUTHORITY_REVIEW_API_URL':'http://127.0.0.1:3002'})
        finally:
            if modules.resolve().is_relative_to(source.resolve()) and not modules.is_symlink():shutil.rmtree(modules)
            else:raise RuntimeError('Unexpected temporary dependencies path.')
        (app/'UI_BUILD.json').write_text(json.dumps({'commit':commit,'base':str(previous),'scope':'EVM presentation only'})+'\n')
        artifact.parent.mkdir(exist_ok=True)
        def include(info):
            parts=Path(info.name).parts
            return None if any(part in ('node_modules','test-artifacts','e2e') for part in parts) or '.next' in parts and 'cache' in parts else info
        with tarfile.open(artifact,'x:gz') as output:output.add(app,arcname='.',filter=include)
    print(sha256(artifact)+'  '+str(artifact),flush=True)
    print('UI-only Linux build ready. No service or runtime configuration changed.')


if __name__=='__main__':main()
