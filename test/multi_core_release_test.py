import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from multi_core_release import extract_artifact, sha256, verify_artifact, verify_dependencies, verify_protected_code


class ReleaseVerificationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)

    def file(self, root, name, value='same'):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)
        return path

    def test_dependency_reuse_allows_scripts_but_rejects_versions_and_locks(self):
        source, old = self.base / 'source', self.base / 'old'
        for root in [source, old]:
            for package in ['', 'apps/walwel/']:
                self.file(root, package + 'package-lock.json')
                self.file(root, package + 'package.json', json.dumps({'dependencies': {'next': '16.4.6'}, 'scripts': {}}))
        self.file(source, 'package.json', json.dumps({'dependencies': {'next': '16.4.6'}, 'scripts': {'test': 'new'}}))
        verify_dependencies(source, old, 'apps/walwel')
        self.file(source, 'apps/walwel/package-lock.json', 'changed')
        with self.assertRaises(ValueError):
            verify_dependencies(source, old, 'apps/walwel')

    def test_protected_sol_and_old_migration_changes_are_rejected(self):
        source, core, walwel = [self.base / name for name in ['source', 'core', 'walwel']]
        for root in [source, core]:
            self.file(root, 'Solana/transfer.js')
            self.file(root, 'src/core/withdrawals/send.js')
            self.file(root, 'migrations/0001_old.sql')
        self.file(source, 'migrations/0030_multi_core_profile_drafts.sql')
        self.file(source, 'src/core/networks/catalog.js', 'new')
        verify_protected_code(source, core, walwel)
        self.file(source, 'Solana/transfer.js', 'changed')
        with self.assertRaises(ValueError):
            verify_protected_code(source, core, walwel)
        self.file(source, 'Solana/transfer.js')
        self.file(source, 'migrations/0001_old.sql', 'changed')
        with self.assertRaises(ValueError):
            verify_protected_code(source, core, walwel)

    def archive(self, name, data=b'fixture', kind=None):
        path = self.base / 'artifact.tar.gz'
        with tarfile.open(path, 'w:gz') as archive:
            info = tarfile.TarInfo(name)
            if kind is not None:
                info.type = kind
                info.linkname = '/etc/passwd'
                archive.addfile(info)
            else:
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        return path

    def test_artifacts_reject_traversal_links_dependencies_and_runtime_secrets(self):
        for name, kind in [('../escape', None), ('/absolute', None), ('node_modules/pkg/file', None),
                           ('.env', None), ('link', tarfile.SYMTYPE), ('hardlink', tarfile.LNKTYPE)]:
            with self.subTest(name=name):
                path = self.archive(name, kind=kind)
                with self.assertRaises(ValueError):
                    extract_artifact(path, self.base / 'out')
        self.assertFalse((self.base.parent / 'escape').exists())

    def test_artifact_checksum_is_checked_before_extracting(self):
        path = self.archive('DEPLOYED_COMMIT', b'a' * 40)
        with self.assertRaises(ValueError):
            verify_artifact(path, 'a' * 40, 'b' * 64, self.base / 'out')
        self.assertEqual(list((self.base / 'out').iterdir()), [])
        self.assertEqual(len(sha256(path)), 64)


if __name__ == '__main__':
    unittest.main()
