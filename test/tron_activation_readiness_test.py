"""Deployment must tolerate startup 503 while retaining a bounded deadline."""
import ast
import io
import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
import urllib.error


class Response(io.BytesIO):
    status = 200


class ActivationReadinessTest(unittest.TestCase):
    def reader(self, responses, clock):
        tree = ast.parse((Path(__file__).parents[1] / 'scripts/deploy-tron-mainnet.py').read_text())
        function = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == 'wait_http_ready')
        request = SimpleNamespace(urlopen=Mock(side_effect=responses))
        timing = SimpleNamespace(monotonic=Mock(side_effect=clock), sleep=Mock())
        scope = {'time': timing, 'json': json, 'print': Mock(),
                 'urllib': SimpleNamespace(request=request, error=urllib.error)}
        exec(compile(ast.Module(body=[function], type_ignores=[]), '<activation-readiness>', 'exec'), scope)
        return scope['wait_http_ready'], request, timing

    def test_waits_through_503_and_unready_json(self):
        wait, request, timing = self.reader([
            urllib.error.HTTPError('http://localhost', 503, 'starting', {}, None),
            Response(b'{"ready":false}'), Response(b'{"ready":true}')], [0, 0, 3, 6])
        wait('http://localhost', require_ready=True)
        self.assertEqual(request.urlopen.call_count, 3)
        self.assertEqual(timing.sleep.call_count, 2)

    def test_permanent_failure_exits_at_deadline(self):
        wait, request, _ = self.reader([
            urllib.error.HTTPError('http://localhost', 503, 'starting', {}, None)], [0, 0, 4])
        with self.assertRaisesRegex(RuntimeError, 'deadline exceeded: HTTP 503'):
            wait('http://localhost', timeout=3)
        self.assertEqual(request.urlopen.call_count, 1)

    def test_authentication_error_is_not_retried(self):
        wait, request, timing = self.reader([
            urllib.error.HTTPError('http://localhost', 401, 'unauthorized', {}, None)], [0, 0])
        with self.assertRaisesRegex(RuntimeError, 'HTTP 401'):
            wait('http://localhost')
        self.assertEqual(request.urlopen.call_count, 1)
        timing.sleep.assert_not_called()


class PreparedActivationTest(unittest.TestCase):
    def exercise(self, fail_readiness=False):
        tree = ast.parse((Path(__file__).parents[1] / 'scripts/deploy-tron-mainnet.py').read_text())
        function = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == 'activate_prepared')
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            def mapped(value):
                return root / str(value).lstrip('/')
            units = ('blackchin-tron-api.service', 'blackchin-tron-worker.service', 'blackchin-tron-signer.service')
            for kind, unit in zip(('api', 'worker', 'signer'), units):
                path = mapped('/etc/systemd/system') / unit
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('expected:' + kind)
            site = root / 'nginx-site'
            original = b'    location ^~ /api/v1/ {\n    }\n'
            site.write_bytes(original)
            base = root / 'base'
            base.mkdir()
            saved = []
            def save(path, data, **kwargs):
                saved.append(path)
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open('xb') as stream:
                    stream.write(data.encode() if isinstance(data, str) else data)
            run = Mock(return_value=SimpleNamespace(stdout=json.dumps({
                'executionReady': True, 'policyMode': 'network-usd', 'workers': [{'status': 'ok'}]})))
            scope = {'Path': mapped, 'BASE': base, 'PRIVATE': 'review.service', 'SITE': site, 'NETWORK': 'tron-mainnet',
                     'UNITS': units, 'BRIDGE': root / 'bridge.json', 'REVIEW': root / 'review.json',
                     'service': lambda runtime, kind: 'expected:' + kind, 'save': save,
                     'public_file': lambda path: (path.read_bytes(), path.stat()),
                     'replace': lambda path, data, meta: path.write_bytes(data),
                     'run': run, 'cwd': lambda unit: root / ('api' if unit == 'blackchin-api' else 'private'),
                     'wait_http_ready': Mock(side_effect=RuntimeError('Readiness deadline exceeded') if fail_readiness else None),
                     'subprocess': SimpleNamespace(run=Mock()), 'json': json, 'time': time,
                     'os': os, 'print': Mock()}
            exec(compile(ast.Module(body=[function], type_ignores=[]), '<prepared-activation>', 'exec'), scope)
            args = SimpleNamespace(commit='prepared-commit', runtime_sha='unused', ui_sha='verified-ui')
            operation = lambda: scope['activate_prepared'](args, root / 'runtime', root / 'ui.tar.gz', root / 'previous-api', root / 'previous-private', root / 'api', root / 'private')
            if fail_readiness:
                with self.assertRaisesRegex(RuntimeError, 'deadline exceeded'):
                    operation()
                self.assertEqual(site.read_bytes(), original)
                self.assertFalse((base / 'deployment.json').exists())
                self.assertFalse(mapped('/etc/systemd/system/blackchin-api.service.d/99-tron.conf').exists())
                self.assertFalse(mapped('/etc/systemd/system/review.service.d/99-tron.conf').exists())
                scope['subprocess'].run.assert_any_call(['systemctl', 'stop', *units], cwd='/', timeout=60)
            else:
                operation()
                self.assertEqual(json.loads((base / 'deployment.json').read_text())['networkId'], 'tron-mainnet')
                self.assertEqual(scope['wait_http_ready'].call_count, 2)
            self.assertFalse(any(path.name in units for path in saved))
            for kind, unit in zip(('api', 'worker', 'signer'), units):
                self.assertEqual((mapped('/etc/systemd/system') / unit).read_text(), 'expected:' + kind)

    def test_existing_units_are_reused_without_overwrite(self):
        self.exercise()

    def test_persistent_readiness_failure_restores_routes_and_keeps_units(self):
        self.exercise(fail_readiness=True)


if __name__ == '__main__':
    unittest.main()
