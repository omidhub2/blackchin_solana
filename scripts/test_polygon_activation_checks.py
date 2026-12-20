import copy
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

from polygon_activation_checks import bridge_probe_code, readiness_status, validate_cursor


class PolygonActivationChecks(unittest.TestCase):
    def test_scanner_resume_requires_exact_finalized_canonical_block_without_changing_cursor(self):
        cursor = dict(network_id='polygon-mainnet', height='70', status='running', block_hash='0x' + 'a' * 64)
        original = copy.deepcopy(cursor)
        block = dict(number='0x46', hash=cursor['block_hash'])
        validate_cursor(cursor, block, '80')
        self.assertEqual(cursor, original)
        invalid = [({**cursor, 'status': 'quarantined'}, block, '80'),
                   (cursor, {**block, 'hash': '0x' + 'b' * 64}, '80'),
                   (cursor, block, '69'), (cursor, {**block, 'number': '0x45'}, '80'),
                   ({**cursor, 'network_id': 'bsc-mainnet'}, block, '80')]
        for values in invalid:
            with self.assertRaises(RuntimeError):
                validate_cursor(*values)
        self.assertEqual(cursor, original)

    def test_healthy_workers_alone_cannot_pass_api_or_authority_checks(self):
        health = dict(ready=True, networkId='polygon-mainnet', chainId='137', policyMode='network-usd', executionReady=True,
                      withdrawalsEnabled=True, workers=[dict(name=name, status='ok') for name in ('custody', 'scanner', 'withdrawals', 'webhooks')])
        self.assertTrue(readiness_status(health, {'ready': True})[0])
        self.assertFalse(readiness_status(health)[0])
        self.assertFalse(readiness_status({**health, 'chainId': '56'}, {'ready': True})[0])
        ready, diagnostic = readiness_status({'probeError': 'ERR_MODULE_NOT_FOUND', 'privateValue': 'do-not-print'})
        self.assertFalse(ready)
        self.assertEqual(diagnostic['probeError'], 'ERR_MODULE_NOT_FOUND')
        self.assertNotIn('privateValue', diagnostic)

    def test_bridge_probe_loads_full_core_instead_of_standalone_artifact(self):
        with tempfile.TemporaryDirectory(prefix='polygon-probe-') as name:
            root = Path(name)
            core, artifact = root / 'core runtime', root / 'standalone'
            source = "import{AppError}from'../../core/errors.js';export async function evmBridge(network,actor,operation){if(network!=='polygon-mainnet'||operation!=='health')throw new AppError();return {ready:true,networkId:network};}"
            for folder in (core, artifact):
                bridge = folder / 'src/infrastructure/security/evm-bridge.js'
                bridge.parent.mkdir(parents=True)
                bridge.write_text(source)
                (folder / 'package.json').write_text('{"type":"module"}')
            errors = core / 'src/core/errors.js'
            errors.parent.mkdir(parents=True)
            errors.write_text('export class AppError extends Error {}')
            node = shutil.which('node')
            broken = subprocess.run([node, '--input-type=module', '-e', bridge_probe_code(artifact)], capture_output=True, text=True)
            self.assertNotEqual(broken.returncode, 0)
            self.assertIn('ERR_MODULE_NOT_FOUND', broken.stderr)
            fixed = subprocess.run([node, '--input-type=module', '-e', bridge_probe_code(core)], check=True, capture_output=True, text=True)
            self.assertEqual(json.loads(fixed.stdout), {'ready': True, 'networkId': 'polygon-mainnet'})
            if os.name == 'posix':
                deployment = runpy.run_path(str(Path(__file__).with_name('activate-polygon-mainnet.py')))
                probe = deployment['probe']
                probe.__globals__['cwd'] = lambda unit: core
                def execute(_runtime, code, **_kwargs):
                    result = subprocess.run([node, '--input-type=module', '-e', code], check=True, capture_output=True, text=True)
                    return json.loads(result.stdout)
                probe.__globals__['node'] = execute
                self.assertEqual(probe(artifact), {'ready': True, 'networkId': 'polygon-mainnet'})


if __name__ == '__main__':
    unittest.main()
