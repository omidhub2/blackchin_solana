import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch
import urllib.parse

class PublicNodeAccess(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.module=runpy.run_path(str(Path(__file__).with_name('stage-publicnode-access.py')))

    def test_credentials_are_bound_to_fixed_https_provider_origins(self):
        auth=self.module['request_auth'];token='fixture+secret/only='
        for network,host in [('bsc-mainnet','bsc-rpc.publicnode.com'),('polygon-mainnet','polygon-bor-rpc.publicnode.com')]:
            for mode in self.module['MODES']:
                url,headers=auth(network,token,mode);parsed=urllib.parse.urlsplit(url)
                self.assertEqual(parsed.scheme,'https');self.assertEqual(parsed.hostname,host)
                self.assertEqual(urllib.parse.unquote(parsed.path[1:]),token)
                self.assertEqual(parsed.query,'');self.assertEqual(headers,{'Content-Type':'application/json'})
        with self.assertRaises(KeyError):auth('unsupported','secret','endpoint-path')
        for mode in ('bearer','x-api-key','query-token',None):
            with self.assertRaisesRegex(self.module['ProbeError'],'UNKNOWN_AUTHENTICATION_MODE'):auth('bsc-mainnet','secret',mode)

    def test_redirects_never_forward_a_credential(self):
        with self.assertRaisesRegex(self.module['ProbeError'],'RPC_REDIRECT_REJECTED'):
            self.module['NoRedirect']().redirect_request(None,None,None,None,None,None)

    def test_rpc_failure_hides_remote_message_and_credentials(self):
        class Response:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return json.dumps({'jsonrpc':'2.0','id':1,'error':{'code':-1,'message':'fixture-secret-sensitive'}}).encode()
        opener=type('Opener',(),{'open':lambda *_args,**_kwargs:Response()})()
        with patch('urllib.request.build_opener',return_value=opener),patch('time.sleep'):
            with self.assertRaises(self.module['ProbeError']) as caught:self.module['rpc']('bsc-mainnet','fixture-secret-sensitive','endpoint-path','eth_chainId',[])
        self.assertEqual(str(caught.exception),'RPC_RESPONSE_REJECTED')

if __name__=='__main__':unittest.main()
