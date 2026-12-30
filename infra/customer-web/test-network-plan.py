import unittest
from exchange_networks import NETWORKS,plan_roots

class RootPlanTest(unittest.TestCase):
    def report(self):
        return {'networks':[{'networkId':name,'ready':True,'configuredRoot':name+'-existing' if name!='solana-mainnet' else None,'configuredRootValid':name!='solana-mainnet','choices':[{'id':name+'-existing'}] if name!='solana-mainnet' else [{'id':'2'},{'id':'6'}]} for name in NETWORKS]}
    def test_ambiguous_root_is_not_guessed(self):
        selected,unresolved=plan_roots(self.report())
        self.assertNotIn('solana-mainnet',selected);self.assertEqual(unresolved[0]['networkId'],'solana-mainnet')
    def test_explicit_owned_root_connects_all(self):
        selected,unresolved=plan_roots(self.report(),{'solana-mainnet':'6'})
        self.assertFalse(unresolved);self.assertEqual(len(selected),6);self.assertEqual(selected['bsc-mainnet'],'bsc-mainnet-existing')
    def test_foreign_root_or_replacement_rejected(self):
        with self.assertRaises(ValueError):plan_roots(self.report(),{'solana-mainnet':'99'})
        with self.assertRaises(ValueError):plan_roots(self.report(),{'bsc-mainnet':'another-root'})
    def test_unready_or_invalid_existing_root_blocks_activation(self):
        report=self.report();report['networks'][0]['ready']=False
        with self.assertRaises(ValueError):plan_roots(report)
        report=self.report();report['networks'][0]['configuredRootValid']=False
        with self.assertRaises(ValueError):plan_roots(report)

if __name__=='__main__':unittest.main()
