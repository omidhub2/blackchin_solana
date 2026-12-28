"""Regression tests for source overlays across symlinked service directories."""
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

COPY = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/activate-ton-fee-sponsor.py'))['copy_overlay_file']

@unittest.skipIf(os.name == 'nt', 'Exercise real POSIX release symlinks on the Linux deployment host')
class OverlayTests(unittest.TestCase):
    def test_existing_stage_is_reusable_only_when_overlay_matches(self):
        module=runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/activate-ton-fee-sponsor.py'))
        verify=module['verify_staged_overlay']
        with tempfile.TemporaryDirectory() as temporary:
            base=Path(temporary);source=base/'source';target=base/'target'
            source.mkdir();target.mkdir()
            (source/'module.mjs').write_text('export const valid=true;\n')
            (target/'module.mjs').write_bytes((source/'module.mjs').read_bytes())
            verify(target,source,['module.mjs'])
            (target/'module.mjs').write_text('export const tampered=true;\n')
            with self.assertRaisesRegex(RuntimeError,'STAGED_SOURCE_MISMATCH'):
                verify(target,source,['module.mjs'])

    def test_readiness_503_remains_pending_until_full_readiness(self):
        import io
        import urllib.error
        from unittest.mock import patch
        check=runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/activate-ton-fee-sponsor.py'))['core_readiness']
        pending=urllib.error.HTTPError('http://127.0.0.1:3000/health/ready',503,'Unavailable',{},io.BytesIO(b'{"ready":false}'))
        with patch('urllib.request.urlopen',side_effect=pending):
            with self.assertRaisesRegex(RuntimeError,'CORE_READINESS_PENDING'):check()
        with patch('urllib.request.urlopen',return_value=io.BytesIO(b'{"ready":true}')):check()
        with patch('urllib.request.urlopen',return_value=io.BytesIO(b'{"ready":"true"}')):
            with self.assertRaisesRegex(RuntimeError,'CORE_READINESS_PENDING'):check()

    def test_symlinked_ton_service_imports_new_dependency_without_mutating_previous_release(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=Path(temporary); original=base/'ton'; prior=base/'review'; staged=base/'staged'
            (original/'services/ton').mkdir(parents=True); (prior/'services').mkdir(parents=True)
            module=original/'services/ton/execution.mjs'
            module.write_text("export const version='old';\n")
            (original/'services/ton/review.mjs').write_text("export {version} from './execution.mjs';\n")
            (prior/'services/ton').symlink_to(original/'services/ton', target_is_directory=True)
            shutil.copytree(prior, staged, symlinks=True, copy_function=os.link)
            helper=base/'helper.mjs';helper.write_text("export const value='fixed';\n")
            replacement=base/'replacement.mjs';replacement.write_text("import {value} from '../../src/helper.mjs';export const version=value;\n")
            COPY(staged, 'src/helper.mjs', helper, (base,))
            COPY(staged, 'services/ton/execution.mjs', replacement, (base,))
            self.assertFalse((staged/'services/ton').is_symlink())
            self.assertEqual(module.read_text(), "export const version='old';\n")
            self.assertEqual((prior/'services/ton/execution.mjs').read_text(), module.read_text())
            self.assertTrue((prior/'services/ton').is_symlink())
            result=subprocess.run(['node','--input-type=module','-e',
                "const m=await import(process.argv[1]);if(m.version!=='fixed')process.exit(1);",
                (staged/'services/ton/review.mjs').as_uri()],capture_output=True,check=True)
            self.assertEqual(result.returncode,0)

    def test_listener_snapshot_matches_only_the_review_process(self):
        module=runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/activate-ton-fee-sponsor.py'))
        listeners=module['review_listeners']; original=listeners.__globals__['run']
        from types import SimpleNamespace
        def run(*args):
            if args[0]=='systemctl':return SimpleNamespace(stdout='123\n')
            return SimpleNamespace(stdout='LISTEN 0 511 127.0.0.1:3002 0.0.0.0:* users:(("node",pid=123,fd=1))\n'
                'LISTEN 0 511 127.0.0.1:3503 0.0.0.0:* users:(("node",pid=123,fd=2))\n'
                'LISTEN 0 511 127.0.0.1:3502 0.0.0.0:* users:(("node",pid=1234,fd=3))\n')
        listeners.__globals__['run']=run
        try:self.assertEqual(listeners(),{'127.0.0.1:3002','127.0.0.1:3503'})
        finally:listeners.__globals__['run']=original

    def test_replacing_a_hardlinked_file_preserves_original_inode_contents(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=Path(temporary);app=base/'app';app.mkdir()
            original=base/'original';original.write_text('old')
            os.link(original, app/'module.js')
            source=base/'source';source.write_text('new')
            COPY(app, 'module.js', source, (base,))
            self.assertEqual(original.read_text(),'old')
            self.assertEqual((app/'module.js').read_text(),'new')

    def test_rejects_parent_links_outside_allowed_release_storage(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=Path(temporary);allowed=base/'allowed';allowed.mkdir();outside=base/'outside';outside.mkdir()
            app=allowed/'app';app.mkdir();(app/'link').symlink_to(outside,target_is_directory=True)
            source=base/'source';source.write_text('new')
            with self.assertRaises(RuntimeError):COPY(app,'link/module.js',source,(allowed,))
            self.assertEqual(list(outside.iterdir()),[])
            with self.assertRaises(RuntimeError):COPY(app,'../escape.js',source,(allowed,))

if __name__ == '__main__':unittest.main()
