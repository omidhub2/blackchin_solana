import ast
import copy
from pathlib import Path
import unittest

class PublicNodeActivation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tree=ast.parse(Path(__file__).with_name('activate-publicnode-access.py').read_text())
        functions=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ['connected_config','resumed']]
        cls.scope={'copy':copy,'NETWORKS':('bsc-mainnet','polygon-mainnet')}
        exec(compile(ast.Module(body=functions,type_ignores=[]),'publicnode-functions','exec'),cls.scope)

    def test_connection_changes_only_rpc_urls_and_preserves_financial_and_scan_configuration(self):
        for network in self.scope['NETWORKS']:
            original={'networkId':network,'rpcUrl':'https://old.example','tokenLogsUrl':'https://old-logs.example','withdrawalsEnabled':False,'executionEnabled':True,'scannerStartHeight':'100','scannerBatchSize':10,'policyMode':'network-usd','confirmations':20,'database':{'user':'existing-role'},'privateKeyFile':'/existing/key','limits':{'amount':'123'}}
            before=copy.deepcopy(original);url='https://fixed.publicnode.com/fixture-token'
            changed=self.scope['connected_config'](original,network,url)
            self.assertEqual(original,before)
            for key in before:
                self.assertEqual(changed[key],url if key in ['rpcUrl','tokenLogsUrl'] else before[key])
            changed['limits']['amount']='different';self.assertEqual(original['limits']['amount'],'123')

    def test_other_networks_or_mismatched_configuration_are_rejected(self):
        for config,network in [({'networkId':'ethereum-mainnet'},'ethereum-mainnet'),({'networkId':'polygon-mainnet'},'bsc-mainnet')]:
            with self.assertRaisesRegex(RuntimeError,'NETWORK_CONFIGURATION_MISMATCH'):self.scope['connected_config'](config,network,'https://fixed.example')

    def test_explicit_batch_tuning_preserves_cursor_start_and_execution_policy(self):
        original={'networkId':'bsc-mainnet','scannerBatchSize':100,'scannerStartHeight':'123','withdrawalsEnabled':False,'policyMode':'network-usd'}
        changed=self.scope['connected_config'](original,'bsc-mainnet','https://fixed.example',25)
        self.assertEqual(changed['scannerBatchSize'],25)
        self.assertEqual(changed['scannerStartHeight'],'123');self.assertFalse(changed['withdrawalsEnabled']);self.assertEqual(original['scannerBatchSize'],100)
        smaller={**original,'scannerBatchSize':10}
        self.assertEqual(self.scope['connected_config'](smaller,'bsc-mainnet','https://fixed.example',25)['scannerBatchSize'],10)
        for value in [0,501,True,'25']:
            with self.assertRaisesRegex(RuntimeError,'INVALID_SCANNER_BATCH_SIZE'):self.scope['connected_config'](original,'bsc-mainnet','https://fixed.example',value)

    def test_resume_requires_real_progress_and_fresh_successful_scanner(self):
        good={'cursor':{'status':'running','height':101},'workers':[{'name':'scanner','status':'ok','ageSeconds':1}]}
        self.assertTrue(self.scope['resumed'](good,100))
        self.assertFalse(self.scope['resumed'](good,101))
        for field,value in [('status','error'),('ageSeconds',61),('ageSeconds',None)]:
            bad=copy.deepcopy(good);bad['workers'][0][field]=value;self.assertFalse(self.scope['resumed'](bad,100))
        bad=copy.deepcopy(good);bad['cursor']['status']='quarantined';self.assertFalse(self.scope['resumed'](bad,100))

if __name__=='__main__':unittest.main()
