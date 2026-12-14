import importlib.util
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parent.parent / 'scripts/migration_credentials.py'
spec = importlib.util.spec_from_file_location('migration_credentials', path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
URL = 'postgresql://blackchin_mainnet_migrator:unit-secret@direct.example.com/blackchin_mainnet_v2?sslmode=verify-full'

class MigrationCredentialsTest(unittest.TestCase):
    def test_exact_role_database_direct_connection_and_tls(self):
        self.assertEqual(m.validate_migrator_url(URL), URL)
        for value in [URL.replace('verify-full','require'), URL.replace('_migrator:', '_control:'),
                      URL.replace('_v2?', '?'), URL.replace('direct.example','direct-pooler.example'),
                      URL + '&sslmode=require', URL + '\nDATABASE_URL=unsafe', URL + '#fragment']:
            with self.assertRaises(ValueError) as error:
                m.validate_migrator_url(value)
            self.assertNotIn('unit-secret', str(error.exception))

    def test_root_only_regular_file_metadata(self):
        valid = dict(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_gid=0, st_size=100)
        m.validate_private_metadata(SimpleNamespace(**valid))
        for changes in [dict(st_uid=1000),dict(st_gid=1000),dict(st_mode=stat.S_IFREG | 0o640),
                        dict(st_mode=stat.S_IFDIR | 0o600),dict(st_size=16385)]:
            with self.assertRaises(ValueError):
                m.validate_private_metadata(SimpleNamespace(**{**valid, **changes}))

    def test_literal_env_parsing_and_duplicate_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'migrator.env'
            real_fstat = os.fstat
            def metadata(fd):
                actual = real_fstat(fd)
                return SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_gid=0, st_size=actual.st_size)
            for content, accepted in [('MIGRATOR_DATABASE_URL='+URL+'\n',True),
                                      ('# root-only\nMIGRATOR_DATABASE_URL='+URL,True),
                                      ('DATABASE_URL='+URL,False),
                                      ('MIGRATOR_DATABASE_URL='+URL+'\nMIGRATOR_DATABASE_URL='+URL,False)]:
                path.write_text(content, encoding='utf-8')
                with patch.object(m.os, 'fstat', metadata):
                    if accepted:
                        self.assertEqual(m.read_migrator_env(path),URL)
                    else:
                        with self.assertRaises(ValueError):
                            m.read_migrator_env(path)

    @unittest.skipUnless(hasattr(os,'O_NOFOLLOW'), 'POSIX file protection')
    def test_symlink_is_rejected_before_reading(self):
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory)/'target'; target.write_text('MIGRATOR_DATABASE_URL='+URL)
            link=Path(directory)/'link'; link.symlink_to(target)
            with self.assertRaises(OSError):
                m.read_migrator_env(link)

    def test_missing_file_uses_hidden_prompt_and_insecure_file_does_not(self):
        with patch.object(m,'read_migrator_env',side_effect=FileNotFoundError),patch.object(m.getpass,'getpass',return_value=URL) as prompt:
            self.assertEqual(m.load_migrator_url(),URL); prompt.assert_called_once()
        with patch.object(m,'read_migrator_env',side_effect=ValueError('insecure')),patch.object(m.getpass,'getpass') as prompt:
            with self.assertRaises(ValueError): m.load_migrator_url()
            prompt.assert_not_called()

if __name__=='__main__':
    unittest.main()
