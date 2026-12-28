import ast
from pathlib import Path
import unittest

class PolygonRangeConfig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tree=ast.parse(Path(__file__).with_name('deploy-polygon-range-scanner.py').read_text())
        functions=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ('scanner_config','batch_config','require_runtime')]
        cls.scope={};exec(compile(ast.Module(body=functions,type_ignores=[]),'scanner-config','exec'),cls.scope)
    def test_opt_in_only_changes_rpc_read_and_scanner_strategy(self):
        original={'networkId':'polygon-mainnet','nativeTraceMode':'direct-only','withdrawalsEnabled':False,'scannerStartHeight':'123','scannerBatchSize':25,'policyMode':'per-asset','database':{'user':'existing-role'},'rpcUrl':'https://provider.example/fixture-token'}
        result=self.scope['scanner_config'](original,'worker')
        for key,value in original.items():
            if key!='scannerBatchSize':self.assertEqual(result[key],value)
        self.assertEqual(result['scannerBatchSize'],100)
        self.assertTrue(result['scannerLogRangeEnabled']);self.assertEqual(result['rpcReadRetryLimit'],2)
        self.assertNotIn('scannerLogRangeEnabled',original)
        self.assertNotIn('scannerLogRangeEnabled',self.scope['scanner_config'](original,'api'))
    def test_other_networks_and_existing_trace_mode_cannot_be_silently_changed(self):
        for value in [{'networkId':'bsc-mainnet','nativeTraceMode':'direct-only'},{'networkId':'polygon-mainnet','nativeTraceMode':'parity'}]:
            with self.assertRaises(RuntimeError):self.scope['scanner_config'](value,'worker')
    def test_batch_tuning_changes_only_outer_job_size_on_verified_paced_range_scanner(self):
        original=self.scope['scanner_config']({'networkId':'polygon-mainnet','nativeTraceMode':'direct-only','scannerBatchSize':25,'withdrawalsEnabled':False,'scannerStartHeight':'123'},'worker')
        changed=self.scope['batch_config'](original,100)
        self.assertEqual(changed,{**original,'scannerBatchSize':100});self.assertEqual(original['scannerBatchSize'],100)
        for config,batch in [({**original,'scannerLogRangeEnabled':False},100),({**original,'rpcMinIntervalMs':0},100),(original,101),(original,True)]:
            with self.assertRaises(RuntimeError):self.scope['batch_config'](config,batch)

    def test_shadowed_working_directory_cannot_report_success(self):
        from types import SimpleNamespace
        self.scope['UNITS']=('blackchin-evm-worker@polygon_mainnet',)
        target=Path('/opt/blackchin-evm/releases/polygon-ranges-test')
        def stale(*args,**kw):return SimpleNamespace(stdout='/opt/blackchin-evm/releases/old\n')
        with self.assertRaisesRegex(RuntimeError,'POLYGON_RUNTIME_OVERRIDE_SHADOWED'):
            self.scope['require_runtime'](stale,target)
        def correct(*args,**kw):return SimpleNamespace(stdout=str(target)+'\n')
        self.scope['require_runtime'](correct,target)
    def test_range_override_sorts_after_existing_runtime_overrides(self):
        tree=ast.parse(Path(__file__).with_name('deploy-polygon-range-scanner.py').read_text())
        name=next(node.value.value for node in tree.body if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='DROP_NAME' for t in node.targets))
        self.assertGreater(name,'zzzzzzzzzzzzzz-ton-sponsor.conf')
        self.assertGreater(name,'zzzzzz-walwel-user-mfa.conf')

if __name__=='__main__':unittest.main()
