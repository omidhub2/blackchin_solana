"""Exercise the installer credential reader without importing Linux service code."""
import ast
import os
from pathlib import Path
import re
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


@unittest.skipUnless(hasattr(os, 'O_NOFOLLOW'), 'Linux credential-file checks')
class TronGridEnvironmentTest(unittest.TestCase):
    def setUp(self):
        tree = ast.parse((Path(__file__).parents[1] / 'scripts/deploy-tron-mainnet.py').read_text())
        function = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == 'read_trongrid_env')
        scope = {'os': os, 'stat': stat, 're': re}
        exec(compile(ast.Module(body=[function], type_ignores=[]), '<credential-reader>', 'exec'), scope)
        self.read = scope['read_trongrid_env']
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / 'trongrid.env'
        self.key = 'test-key-not-a-production-secret'
        self.path.write_text('TRONGRID_API_KEY=' + self.key + '\n')
        self.path.chmod(0o600)
        original = os.fstat
        def metadata(fd):
            value = original(fd)
            return SimpleNamespace(st_mode=value.st_mode, st_size=value.st_size, st_uid=0, st_gid=0)
        self.metadata = patch.object(os, 'fstat', side_effect=metadata)
        self.metadata.start()
        self.addCleanup(self.metadata.stop)

    def test_reads_private_key_without_evaluating_shell(self):
        self.assertEqual(self.read(self.path), self.key)

    def test_rejects_duplicate_or_shell_entries_without_echoing_key(self):
        for content in ('TRONGRID_API_KEY=' + self.key + '\nTRONGRID_API_KEY=duplicate',
                        'TRONGRID_API_KEY=$(touch /tmp/unwanted)',
                        'OTHER=' + self.key):
            self.path.write_text(content)
            with self.assertRaises(RuntimeError) as error:
                self.read(self.path)
            self.assertNotIn(self.key, str(error.exception))

    def test_rejects_shared_permissions_and_symlinks(self):
        self.path.chmod(0o640)
        with self.assertRaises(RuntimeError):
            self.read(self.path)
        self.path.chmod(0o600)
        link = self.path.with_name('link.env')
        link.symlink_to(self.path)
        with self.assertRaises(OSError):
            self.read(link)

    def test_rejects_non_root_owner(self):
        with patch.object(os, 'fstat', return_value=SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=1000, st_gid=1000, st_size=50)):
            with self.assertRaises(RuntimeError):
                self.read(self.path)


if __name__ == '__main__':
    unittest.main()
