"""Build a thin core/dashboard release without changing any running service."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from multi_core_release import current_release, extract_artifact, sha256, tree_hashes, verify_dependencies

ALLOWED = {
    'src/api/server.js', 'src/api/routes/dashboard.routes.js',
    'src/api/routes/tenant-wallet.routes.js', 'src/api/routes/evm.routes.js',
    'src/infrastructure/security/evm-bridge.js',
    'src/infrastructure/security/unified-authority-review-server.js',
    'src/core/networks/canonical.js', 'src/core/networks/catalog.js',
}


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def main():
    if sys.platform != 'linux' or os.geteuid() == 0:
        raise SystemExit('Build on Linux as an unprivileged user.')
    repo = Path(run('git', 'rev-parse', '--show-toplevel', capture_output=True, text=True).stdout.strip())
    if run('git', 'status', '--porcelain', '--untracked-files=normal', cwd=repo, capture_output=True, text=True).stdout.strip():
        raise SystemExit('Local source changes preserved; stopped.')
    commit = run('git', 'rev-parse', 'HEAD', cwd=repo, capture_output=True, text=True).stdout.strip()
    artifact = repo / 'dist' / ('evm-dashboard-' + commit + '.tar.gz')
    if artifact.exists():
        raise SystemExit('Existing artifact preserved.')
    if shutil.disk_usage('/tmp').free < 800 * 1024**2:
        raise SystemExit('At least 800 MiB temporary free space is required.')
    previous = current_release(Path('/opt/blackchin-production'))
    evm = Path('/opt/blackchin-evm/current').resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix='evm-dashboard-build-', dir='/tmp') as temporary:
        workspace = Path(temporary)
        archive = workspace / 'source.tar.gz'
        run('git', 'archive', '--format=tar.gz', '--output=' + str(archive), commit, cwd=repo)
        source = workspace / 'source'
        source.mkdir(mode=0o755)
        extract_artifact(archive, source)
        archive.unlink()
        for directory in ('src', 'Solana', 'PostgreSQL', 'config', 'nitro', 'migrations'):
            old, new = tree_hashes(previous, directory), tree_hashes(source, directory)
            unexpected = {path for path in old.keys() | new.keys() if old.get(path) != new.get(path)} - ALLOWED
            if unexpected:
                raise RuntimeError('Unexpected protected-source changes: ' + ', '.join(sorted(unexpected)))
        verify_dependencies(source, previous, 'apps/wallet-web')
        if (source / 'services/evm/package-lock.json').read_bytes() != (evm / 'services/evm/package-lock.json').read_bytes():
            raise RuntimeError('Installed EVM dependency lock mismatch.')
        (source / 'node_modules').symlink_to(previous / 'node_modules', target_is_directory=True)
        (source / 'services/evm/node_modules').symlink_to(evm / 'services/evm/node_modules', target_is_directory=True)
        print('Solana, Rust custody, original migrations and dependency locks verified.', flush=True)
        run('npm', 'run', 'test:multi-core', cwd=source)
        run('node', '--test', '--test-concurrency=1', 'test/unified-authority-review.test.js',
            'test/tenant-withdrawal.service.test.js', 'test/sol-transfer.test.js', cwd=source)
        modules = source / 'apps/wallet-web/node_modules'
        shutil.copytree(previous / 'apps/wallet-web/node_modules', modules, symlinks=True)
        try:
            run('npm', 'run', 'typecheck', cwd=source / 'apps/wallet-web')
            run('npm', 'run', 'build', cwd=source / 'apps/wallet-web', env={
                'PATH': os.environ['PATH'], 'NEXT_TELEMETRY_DISABLED': '1',
                'BLACKCHIN_API_URL': 'http://127.0.0.1:3000', 'AUTHORITY_REVIEW_API_URL': 'http://127.0.0.1:3002'})
        finally:
            if modules.parent.resolve().is_relative_to(source.resolve()) and not modules.is_symlink():
                shutil.rmtree(modules)
            else:
                raise RuntimeError('Unexpected temporary dependency cleanup target.')
        (source / 'node_modules').unlink()
        (source / 'services/evm/node_modules').unlink()
        (source / 'DEPLOYED_COMMIT').write_text(commit + '\n')
        artifact.parent.mkdir(exist_ok=True)
        def include(info):
            parts = Path(info.name).parts
            if any(item in parts for item in ('node_modules', '__pycache__', 'test-artifacts')) or '.next' in parts and 'cache' in parts:
                return None
            return info
        with tarfile.open(artifact, 'x:gz') as output:
            output.add(source, arcname='.', filter=include)
    print(sha256(artifact) + '  ' + str(artifact), flush=True)
    print('Linux core/dashboard artifact ready. No production link, database or service changed.', flush=True)


if __name__ == '__main__':
    main()
