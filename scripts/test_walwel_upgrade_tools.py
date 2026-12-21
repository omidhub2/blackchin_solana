"""Deployment command resolution must survive restricted probe environments."""
import ast
from pathlib import Path
import shutil
import subprocess
import unittest
from unittest.mock import patch


class ToolResolution(unittest.TestCase):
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
