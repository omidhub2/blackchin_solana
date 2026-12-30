import json,unittest
from unittest.mock import patch
from exchange_networks import NETWORKS,plan_roots,owner_root_selection,permit_unused_owner_mappings,wallet_owner_roots,local_database_name,sql_json

class RootPlanTest(unittest.TestCase):
    def test_postgres_multiline_metadata_uses_complete_json(self):
        self.assertEqual(sql_json('BEGIN\n[{"id":"2"},\n {"id":"6"}]\nROLLBACK'),[{'id':'2'},{'id':'6'}])
        self.assertEqual(sql_json('{"users":[{"id":"owner"}],"roots":[{"id":"a"},\n {"id":"b"}]}'),{'users':[{'id':'owner'}],'roots':[{'id':'a'},{'id':'b'}]})
        self.assertEqual(sql_json('[]'),[])
        for invalid in ['{} {}','{"id":"6"}]','BEGIN\n[\nROLLBACK']:
            with self.assertRaisesRegex(ValueError,'Database metadata JSON was invalid'):sql_json(invalid)

    def test_local_tls_database_dns_identity(self):
        loopback=[(2,1,6,'',('127.0.0.1',5432))]
        with patch('exchange_networks.socket.getaddrinfo',return_value=loopback):
            self.assertEqual(local_database_name('postgresql://runtime:private@certificate-host.example:5432/blackchin_core_local?sslmode=verify-full'),'blackchin_core_local')
            for value in ['https://certificate-host.example/db','postgresql://certificate-host.example:5433/db','postgresql://certificate-host.example/invalid/name']:
                with self.assertRaises(ValueError):local_database_name(value)
        for addresses in [[],loopback+[(2,1,6,'',('203.0.113.1',5432))]]:
            with patch('exchange_networks.socket.getaddrinfo',return_value=addresses):
                with self.assertRaises(ValueError):local_database_name('postgresql://host/db')
        with patch('exchange_networks.socket.getaddrinfo',side_effect=OSError('private resolver diagnostic')):
            with self.assertRaisesRegex(ValueError,'^Running local core database identity is unavailable.$'):local_database_name('postgresql://host/db')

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

    def owner_rows(self):
        return [{'network':'mainnet-beta' if name=='solana-mainnet' else name,'coreRootId':'6' if name=='solana-mainnet' else name+'-existing','label':'Owner HD','hasChild0':True,'child0Address':('0:'+'1'*64) if name=='ton-mainnet' else 'public-'+name} for name in NETWORKS]

    def test_owner_email_metadata_resolves_solana_among_other_tenant_roots(self):
        selected=owner_root_selection(self.report(),self.owner_rows())
        self.assertEqual(selected['solana-mainnet'],'6');self.assertEqual(len(selected),6)
        chosen,unresolved=plan_roots(self.report(),selected)
        self.assertFalse(unresolved);self.assertEqual(chosen,selected)

    def test_owner_selection_rejects_other_users_and_multiple_unknown_roots(self):
        with self.assertRaises(ValueError):owner_root_selection(self.report(),self.owner_rows(),{'solana-mainnet':'2'})
        rows=self.owner_rows()+[{**self.owner_rows()[3],'coreRootId':'2'}]
        with self.assertRaises(ValueError):owner_root_selection(self.report(),rows)
        rows[3]['hasChild0']=False
        self.assertEqual(owner_root_selection(self.report(),rows)['solana-mainnet'],'2')

    def test_existing_exchange_addresses_block_owner_mapping_switch(self):
        report=self.report();selected={item['networkId']:item['configuredRoot'] or '6' for item in report['networks']};selected['bsc-mainnet']='another-owned-hd'
        with patch('exchange_networks.sql',return_value='1'):
            with self.assertRaises(ValueError):permit_unused_owner_mappings(report,selected)
        self.assertEqual(report['networks'][0]['configuredRoot'],'bsc-mainnet-existing')
        with patch('exchange_networks.sql',return_value='0'):permit_unused_owner_mappings(report,selected)
        self.assertIsNone(report['networks'][0]['configuredRoot'])

    def test_setup_reads_public_metadata_only_and_verifies_child_zero(self):
        rows=self.owner_rows();data={'users':[{'id':'owner-id','status':'active'}],'roots':rows}
        def query(database,statement):
            self.assertEqual(database,'walwel')
            for private in ['password_hash','totp_envelope','mnemonic','recovery_hash']:self.assertNotIn(private,statement)
            self.assertIn('BEGIN READ ONLY',statement)
            return 'BEGIN\n'+json.dumps(data)+'\nROLLBACK'
        def core(config,path):
            if path.startswith('/hd-wallets/'):
                return {'hdWalletId':'6','network':'mainnet-beta','status':'active','publicKey':'public-solana-mainnet'}
            name=path.split('/')[2];local=next(row for row in rows if row['network']==name)
            return {'items':[{'root_id':local['coreRootId'],'network_id':name,'tenant_id':'2','account_index':0,'status':'active','address':local['child0Address']}]}
        env='WALWEL_TENANT_ID=2\nWALWEL_DATABASE_URL=postgresql://runtime:example@127.0.0.1/walwel\n'
        with patch('exchange_networks.Path.read_text',return_value=env),patch('exchange_networks.sql',side_effect=query),patch('exchange_networks.get',side_effect=core):
            self.assertEqual(wallet_owner_roots({'coreTenantId':'2'},self.report(),'owner@example.test')['solana-mainnet'],'6')
            with self.assertRaises(ValueError):wallet_owner_roots({'coreTenantId':'1'},self.report(),'owner@example.test')
        def wrong_child(config,path):
            result=core(config,path)
            if path.startswith('/hd-wallets/'):result['publicKey']='a-different-owner-address'
            return result
        with patch('exchange_networks.Path.read_text',return_value=env),patch('exchange_networks.sql',side_effect=query),patch('exchange_networks.get',side_effect=wrong_child):
            with self.assertRaises(ValueError):wallet_owner_roots({'coreTenantId':'2'},self.report(),'owner@example.test')
        data['users'].append({'id':'duplicate','status':'active'})
        with patch('exchange_networks.Path.read_text',return_value=env),patch('exchange_networks.sql',side_effect=query):
            with self.assertRaises(ValueError):wallet_owner_roots({'coreTenantId':'2'},self.report(),'owner@example.test')

if __name__=='__main__':unittest.main()
