"""Verification shared by the low-space builder and controlled deployer."""
import hashlib
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import tarfile
import shutil
import tempfile

BASES = (Path('/opt/blackchin-production'), Path('/opt/walwel'))
ALLOWED_CORE = {'src/api/routes/tenant-wallet.routes.js', 'src/api/routes/dashboard.routes.js',
                'src/api/routes/network-foundation.routes.js', 'src/infrastructure/database/network-profile.repository.js'}
ALLOWED_WALWEL = {'apps/walwel/server/app.mjs', 'apps/walwel/server/wallets.mjs'}


def sha256(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def current_release(base):
    current = (base / 'current').resolve(strict=True)
    if current.parent != (base / 'releases').resolve(strict=True):
        raise ValueError('Current release is outside its release directory.')
    commit = (current / 'DEPLOYED_COMMIT').read_text().strip()
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise ValueError('Existing release identity is invalid.')
    return current


def verify_dependencies(source, previous, app):
    for relative in ['package-lock.json', f'{app}/package-lock.json']:
        if (source / relative).read_bytes() != (previous / relative).read_bytes():
            raise ValueError('Dependency lock changed; dependency reuse is forbidden.')
    for relative in ['package.json', f'{app}/package.json']:
        before, after = [json.loads((root / relative).read_text()) for root in [previous, source]]
        before.pop('scripts', None)
        after.pop('scripts', None)
        if before != after:
            raise ValueError('Package configuration changed; full dependency review required.')


def tree_hashes(root, directory):
    return {str(path.relative_to(root)).replace('\\', '/'): sha256(path)
            for path in (root / directory).rglob('*')
            if path.is_file() and '__pycache__' not in path.parts}


def verify_protected_code(source, core, walwel):
    # Exact comparisons protect the proven transaction, signer and identity code.
    for directory in ['src', 'Solana', 'PostgreSQL', 'config', 'nitro']:
        before, after = tree_hashes(core, directory), tree_hashes(source, directory)
        changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
        unexpected = changed - ALLOWED_CORE
        unexpected = {path for path in unexpected if not path.startswith('src/core/networks/')}
        if unexpected:
            raise ValueError('Protected core code differs: ' + ', '.join(sorted(unexpected)))
    before, after = tree_hashes(walwel, 'apps/walwel/server'), tree_hashes(source, 'apps/walwel/server')
    changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
    if changed - ALLOWED_WALWEL:
        raise ValueError('Walwel identity or schema code changed.')
    before, after = tree_hashes(core, 'migrations'), tree_hashes(source, 'migrations')
    expected = 'migrations/0030_multi_core_profile_drafts.sql'
    if any(after.get(path) != digest for path, digest in before.items()):
        raise ValueError('An installed migration changed or disappeared.')
    if set(after) - set(before) not in [set(), {expected}]:
        raise ValueError('Unexpected migration addition.')
    if expected not in after:
        raise ValueError('Multi-core migration is missing.')


def extract_artifact(artifact, destination):
    options = {'fileobj': artifact} if hasattr(artifact, 'read') else {'name': artifact}
    with tarfile.open(mode='r:gz', **options) as archive:
        for member in archive.getmembers():
            parts = PurePosixPath(member.name).parts
            if PurePosixPath(member.name).is_absolute() or PureWindowsPath(member.name).drive or '\\' in member.name or '..' in parts or 'node_modules' in parts or '.git' in parts:
                raise ValueError('Unsafe artifact path or embedded dependencies.')
            if not (member.isfile() or member.isdir()):
                raise ValueError('Artifact links and special files are forbidden.')
            if any(part in {'.env', '.env.local', '.env.production', 'api.env', 'migrator.env'} for part in parts):
                raise ValueError('Runtime configuration in artifact.')
        archive.extractall(destination, filter='data')


def verify_artifact(artifact, commit, checksum, destination):
    if not re.fullmatch('[a-f0-9]{40}', commit) or not re.fullmatch('[a-f0-9]{64}', checksum):
        raise ValueError('Invalid artifact identity.')
    # Verify a private snapshot, so replacing/modifying the caller-owned input
    # between checksum verification and privileged extraction cannot change it.
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile(dir=destination) as snapshot:
        with Path(artifact).open('rb') as original:
            shutil.copyfileobj(original, snapshot)
        snapshot.seek(0)
        if hashlib.file_digest(snapshot, 'sha256').hexdigest() != checksum:
            raise ValueError('Artifact checksum mismatch.')
        snapshot.seek(0)
        extract_artifact(snapshot, destination)
    if (destination / 'DEPLOYED_COMMIT').read_text().strip() != commit:
        raise ValueError('Artifact source commit mismatch.')
    for app in ['apps/wallet-web', 'apps/walwel']:
        if not (destination / app / '.next/BUILD_ID').is_file():
            raise ValueError('Compiled web application is missing.')
