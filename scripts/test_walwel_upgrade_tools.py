"""Deployment command resolution must survive restricted probe environments."""
import ast
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


class ToolResolution(unittest.TestCase):
    def test_new_base_keeps_new_scanner_and_preserves_old_prepared_adapter(self):
        source=ast.parse(Path(__file__).with_name('walwel_multichain_core.py').read_text())
        helper=next(node for node in source.body if isinstance(node,ast.FunctionDef) and node.name=='prepare_adapter')
        scope={'hashlib':hashlib,'Path':Path,'shutil':shutil,'os':os,'tempfile':tempfile}
        exec(compile(ast.Module(body=[helper],type_ignores=[]),'adapter-preparation','exec'),scope)
        def replace(path,data):
            path.parent.mkdir(parents=True,exist_ok=True)
            temporary=path.with_name(path.name+'.new')
            temporary.write_bytes(data);temporary.replace(path)
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            old=root/'old-base';new=root/'range-base'
            for base,scanner in [(old,b'old scanner'),(new,b'bounded range scanner')]:
                base.mkdir();(base/'scanner.mjs').write_bytes(scanner);(base/'engine.mjs').write_bytes(b'corporate engine')
            content={'engine.mjs':b'guarded Walwel adapter'}
            first=scope['prepare_adapter'](old,'a'*40,'blackchin-evm-api@bsc_mainnet',content,replace)
            second=scope['prepare_adapter'](new,'a'*40,'blackchin-evm-api@bsc_mainnet',content,replace)
            self.assertNotEqual(first,second)
            self.assertEqual((second/'scanner.mjs').read_bytes(),b'bounded range scanner')
            self.assertEqual((first/'scanner.mjs').read_bytes(),b'old scanner')
            self.assertEqual((new/'engine.mjs').read_bytes(),b'corporate engine')
            self.assertEqual((second/'WALWEL_CORE_BASE').read_text().strip(),str(new))
            (second/'engine.mjs').write_bytes(b'corrupt adapter')
            with self.assertRaisesRegex(RuntimeError,'Prepared core adapter mismatch'):
                scope['prepare_adapter'](new,'a'*40,'blackchin-evm-api@bsc_mainnet',content,replace)

    def test_private_probe_uses_absolute_system_tool_with_minimal_environment(self):
        # Extract the portable helper without importing Linux-only deployment APIs.
        source=ast.parse(Path(__file__).with_name('update-walwel-multichain.py').read_text())
        helper=next(node for node in source.body if isinstance(node,ast.FunctionDef) and node.name=='run')
        scope={'shutil':shutil,'subprocess':subprocess,'SYSTEM_PATH':'/usr/sbin:/usr/bin:/sbin:/bin'}
        exec(compile(ast.Module(body=[helper],type_ignores=[]),'deployment-run','exec'),scope)
        environment={'PATH':'/usr/bin:/bin','WALWEL_TENANT_ID':'2'}
        with patch.object(shutil,'which',return_value='/usr/sbin/runuser') as find,patch.object(subprocess,'run') as execute:
            scope['run']('runuser','--version',env=environment,capture_output=True)
            find.assert_called_once_with('runuser',path=scope['SYSTEM_PATH'])
            execute.assert_called_once_with(('/usr/sbin/runuser','--version'),cwd='/',check=True,env=environment,capture_output=True)
        with patch.object(shutil,'which',return_value=None),patch.object(subprocess,'run') as execute:
            with self.assertRaisesRegex(RuntimeError,'Required system executable missing'):scope['run']('missing-tool')
            execute.assert_not_called()


if __name__=='__main__':unittest.main()
