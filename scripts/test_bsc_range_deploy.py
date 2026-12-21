import ast
from pathlib import Path
import unittest

class BscRangeConfig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tree=ast.parse(Path(__file__).with_name('deploy-bsc-range-scanner.py').read_text())
        functions=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ('scanner_config','batch_config')]
        cls.scope={};exec(compile(ast.Module(body=functions,type_ignores=[]),'scanner-config','exec'),cls.scope)
    def test_opt_in_only_changes_rpc_read_and_scanner_strategy(self):
        original={'networkId':'bsc-mainnet','nativeTraceMode':'direct-only','withdrawalsEnabled':False,'scannerStartHeight':'123','scannerBatchSize':25,'policyMode':'per-asset','database':{'user':'existing-role'},'rpcUrl':'https://provider.example/fixture-token'}
        result=self.scope['scanner_config'](original,'worker')
        for key,value in original.items():self.assertEqual(result[key],value)
        self.assertTrue(result['scannerLogRangeEnabled']);self.assertEqual(result['rpcReadRetryLimit'],2)
        self.assertNotIn('scannerLogRangeEnabled',original)
        self.assertNotIn('scannerLogRangeEnabled',self.scope['scanner_config'](original,'api'))
    def test_other_networks_and_existing_trace_mode_cannot_be_silently_changed(self):
        for value in [{'networkId':'polygon-mainnet','nativeTraceMode':'direct-only'},{'networkId':'bsc-mainnet','nativeTraceMode':'parity'}]:
            with self.assertRaises(RuntimeError):self.scope['scanner_config'](value,'worker')
    def test_batch_tuning_changes_only_outer_job_size_on_verified_paced_range_scanner(self):
        original=self.scope['scanner_config']({'networkId':'bsc-mainnet','nativeTraceMode':'direct-only','scannerBatchSize':25,'withdrawalsEnabled':False,'scannerStartHeight':'123'},'worker')
        changed=self.scope['batch_config'](original,100)
        self.assertEqual(changed,{**original,'scannerBatchSize':100});self.assertEqual(original['scannerBatchSize'],25)
        for config,batch in [({**original,'scannerLogRangeEnabled':False},100),({**original,'rpcMinIntervalMs':0},100),(original,101),(original,True)]:
            with self.assertRaises(RuntimeError):self.scope['batch_config'](config,batch)

if __name__=='__main__':unittest.main()
