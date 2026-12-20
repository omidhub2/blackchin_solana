"""Mainnet records, routes and files must survive Testnet retirement unchanged."""
import ast
import json
from pathlib import Path
import re
import unittest


def helpers():
    tree=ast.parse((Path(__file__).parents[1]/'scripts/retire-evm-testnets.py').read_text())
    names={'only_mainnets','code_without_testnets','planned_paths','validate_removal','peer_without_testnets'}
    scope={'Path':Path,'re':re,'TARGETS':{'bsc-testnet':('bsc_testnet','97'),'ethereum-sepolia':('ethereum_sepolia','11155111')},
           'MAINNETS':('bsc-mainnet','ethereum-mainnet')}
    exec(compile(ast.Module(body=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in names],type_ignores=[]),'<retirement-helpers>','exec'),scope)
    return scope


class RetirementSafetyTest(unittest.TestCase):
    def setUp(self): self.functions=helpers()

    def test_registry_preserves_entire_mainnet_entries(self):
        bsc={'networkId':'bsc-mainnet','keyFile':'existing-bsc-key','url':'http://127.0.0.1:3220/','nested':{'policy':'unchanged'}}
        eth={'networkId':'ethereum-mainnet','keyFile':'existing-eth-key','url':'http://127.0.0.1:3230/'}
        original={'networks':[bsc,{'networkId':'bsc-testnet'},eth,{'networkId':'ethereum-sepolia'}],'version':3}
        snapshot=json.dumps(original,sort_keys=True)
        self.assertEqual(self.functions['only_mainnets'](original),{'networks':[bsc,eth],'version':3})
        self.assertEqual(json.dumps(original,sort_keys=True),snapshot)

    def test_unknown_duplicate_or_missing_mainnet_stops_cleanup(self):
        for ids in (['bsc-mainnet'],['bsc-mainnet','ethereum-mainnet','unexpected'],['bsc-mainnet','ethereum-mainnet','bsc-mainnet']):
            with self.assertRaises(RuntimeError): self.functions['only_mainnets']({'networks':[{'networkId':value} for value in ids]})

    def test_domain_removal_keeps_mainnet_and_transaction_code(self):
        source="export const EVM_NETWORKS=Object.freeze({'ethereum-mainnet':{chainId:'1'},'bsc-mainnet':{chainId:'56'},'bsc-testnet':{chainId:'97'},'ethereum-sepolia':{chainId:'11155111'}});\nexport function sign(){return 'original';}\n"
        result=self.functions['code_without_testnets']('services/evm/domain.mjs',source)
        self.assertEqual(result,"export const EVM_NETWORKS=Object.freeze({'ethereum-mainnet':{chainId:'1'},'bsc-mainnet':{chainId:'56'}});\nexport function sign(){return 'original';}\n")

    def test_mainnet_and_tron_peer_rules_preserved_byte_for_byte(self):
        keep=b'local blackchin_evm_bsc_mainnet evm_bsc_mainnet_reviewer peer map=mainnet\nlocal blackchin_tron_mainnet tron_mainnet_reviewer peer map=tron\nlocal all all peer\n'
        remove=b'local blackchin_evm_bsc_testnet evm_bsc_testnet_reviewer peer map=test\ntest blackchin-authority-review evm_ethereum_sepolia_authority\n'
        self.assertEqual(self.functions['peer_without_testnets'](keep+remove),keep)

    def test_mainnet_or_parent_directories_cannot_be_deleted(self):
        for path in ('/etc/blackchin-evm','/etc/blackchin-evm/bsc_mainnet','/etc/blackchin-evm/ethereum_mainnet','/etc/blackchin-production','/opt/blackchin-evm/releases'):
            with self.assertRaises(RuntimeError): self.functions['validate_removal'](Path(path))

    def test_bridge_rejects_unexpected_catalog_without_rewriting(self):
        source="const IDS = new Set(['ethereum-mainnet','bsc-mainnet','unexpected']);"
        with self.assertRaises(RuntimeError): self.functions['code_without_testnets']('src/infrastructure/security/evm-bridge.js',source)


if __name__=='__main__': unittest.main()
