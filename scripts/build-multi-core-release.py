"""Build both Linux frontends sequentially, reusing verified dependency versions.
Only temporary dependency copies are removed. Production paths remain read-only.
"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

from multi_core_release import BASES, current_release, extract_artifact, sha256, verify_dependencies, verify_protected_code


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def main():
    if sys.platform != 'linux' or os.geteuid() == 0:
        raise SystemExit('Build on Linux as an unprivileged user.')
    repo = Path(run('git', 'rev-parse', '--show-toplevel', capture_output=True, text=True).stdout.strip())
    if run('git', 'status', '--porcelain', '--untracked-files=normal', cwd=repo, capture_output=True, text=True).stdout.strip():
        raise SystemExit('Commit all build-source changes first.')
    commit = run('git', 'rev-parse', 'HEAD', cwd=repo, capture_output=True, text=True).stdout.strip()
    artifact = repo / 'dist' / f'multi-core-{commit}.tar.gz'
    if artifact.exists():
        raise SystemExit('Artifact already exists; preserve the verified build.')
    if shutil.disk_usage('/tmp').free < 850 * 1024**2:
        raise SystemExit('At least 850 MiB free is required for sequential frontend builds.')
    core, walwel = [current_release(base) for base in BASES]
    with tempfile.TemporaryDirectory(prefix='multi-core-build-', dir='/tmp') as temporary:
        workspace = Path(temporary)
        archive = workspace / 'source.tar.gz'
        run('git', 'archive', '--format=tar.gz', '--output=' + str(archive), commit, cwd=repo)
        source = workspace / 'source'
        source.mkdir()
        extract_artifact(archive, source)
        archive.unlink()
        verify_protected_code(source, core, walwel)
        print('Protected Solana, custody, identity and applied migrations match the installed releases.', flush=True)
        (source / 'node_modules').symlink_to(core / 'node_modules', target_is_directory=True)
        run('npm', 'run', 'test:multi-core', cwd=source)
        run('node', '--test', '--test-concurrency=1', 'test/solana-network-identity.test.js',
            'test/tenant-wallet.api.test.js', 'test/tenant-withdrawal.api.test.js',
            'test/tenant-withdrawal.service.test.js', 'test/walwel-security.test.js', cwd=source)
        for app, previous in [('apps/wallet-web', core), ('apps/walwel', walwel)]:
            verify_dependencies(source, previous, app)
            modules = source / app / 'node_modules'
            # A private copy avoids Turbopack symlink boundaries and cannot write through to production.
            shutil.copytree(previous / app / 'node_modules', modules, symlinks=True)
            try:
                run('npm', 'run', 'typecheck', cwd=source / app)
                environment = {'PATH': os.environ['PATH'], 'NEXT_TELEMETRY_DISABLED': '1',
                               'BLACKCHIN_API_URL': 'http://127.0.0.1:3000'}
                run('npm', 'run', 'build', cwd=source / app, env=environment)
            finally:
                if modules.parent.resolve().is_relative_to(source.resolve()) and not modules.is_symlink():
                    shutil.rmtree(modules)
                else:
                    raise RuntimeError('Refusing unexpected dependency cleanup target.')
        (source / 'node_modules').unlink()
        (source / 'DEPLOYED_COMMIT').write_text(commit + '\n')
        artifact.parent.mkdir(exist_ok=True)
        def include(info):
            parts = Path(info.name).parts
            if '__pycache__' in parts or 'test-artifacts' in parts or 'node_modules' in parts:
                return None
            if '.next' in parts and 'cache' in parts:
                return None
            return info
        with tarfile.open(artifact, 'x:gz') as output:
            output.add(source, arcname='.', filter=include)
    print(sha256(artifact) + '  ' + str(artifact), flush=True)
    print('Both Linux web builds and isolated tests passed. No service changed.', flush=True)


if __name__ == '__main__':
    main()
