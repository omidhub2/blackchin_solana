"""An asset/readiness update must not modify signing, policies or old schemas."""
import ast
from pathlib import Path
import tempfile
import unittest


class SourceGuardTest(unittest.TestCase):
    def setUp(self):
        tree=ast.parse((Path(__file__).parents[1]/'scripts/update-tron-catalog.py').read_text())
        scope={}
        exec(compile(ast.Module(body=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ('strip_health','strip_token_verification','verify_runtime')],type_ignores=[]),'<tron-source-guard>','exec'),scope)
        self.verify=scope['verify_runtime']
        self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup)
        self.old=Path(self.temporary.name)/'old';self.new=Path(self.temporary.name)/'new'
        for root in (self.old,self.new):
            for name in ('services/tron/config.mjs','services/tron/package.json','services/tron/package-lock.json','services/tron/sql/business.sql',
                         'src/core/networks/canonical.js','src/core/networks/amounts.js','src/infrastructure/security/hd-envelope.js'):
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text('original immutable source')
            (root/'services/tron/engine.mjs').write_text('import original;\n    async health() { return oldHealth; },\n    async assets() { return originalAssets; },\nfunction sign(){return originalSignature;}\n')
            (root/'services/tron/rpc.mjs').write_text("const allowed=new Set(['/wallet/getcontract','/wallet/getblockbynum']);\nfunction read(){return 'original';}")
            (root/'services/tron/execution-rpc.mjs').write_text(" async function verifyToken(contract){return originalToken;}\n async function getBalance(owner){return originalBalance;}\nfunction broadcast(){return originalBroadcast;}")
        engine=self.new/'services/tron/engine.mjs'
        engine.write_text("import {scannerReadiness} from './scanner-health.mjs';\n"+engine.read_text().replace('return oldHealth','return newHealth'))
        rpc=self.new/'services/tron/rpc.mjs';rpc.write_text(rpc.read_text().replace("'/wallet/getcontract'","'/wallet/getcontract','/wallet/getcontractinfo'"))
        execution=self.new/'services/tron/execution-rpc.mjs';execution.write_text(execution.read_text().replace('return originalToken','return factoryToken'))

    def test_only_readiness_and_added_catalog_modules_can_change(self):
        (self.new/'services/tron/token-catalog.mjs').write_text('new reviewed catalog')
        self.verify(self.old,self.new)

    def test_unrelated_transfer_or_runtime_changes_are_rejected(self):
        for name in ('services/tron/config.mjs','services/tron/package-lock.json','services/tron/sql/business.sql','src/infrastructure/security/hd-envelope.js','services/tron/engine.mjs'):
            path=self.new/name;original=path.read_text()
            path.write_text(original.replace('originalSignature','changedSignature') if name.endswith('engine.mjs') else 'unexpected change')
            with self.assertRaises(RuntimeError):self.verify(self.old,self.new)
            path.write_text(original)

    def test_factory_support_cannot_change_broadcast_or_add_write_rpc(self):
        execution=self.new/'services/tron/execution-rpc.mjs';original=execution.read_text()
        execution.write_text(original.replace('originalBroadcast','changedBroadcast'))
        with self.assertRaises(RuntimeError):self.verify(self.old,self.new)
        execution.write_text(original)
        rpc=self.new/'services/tron/rpc.mjs';rpc.write_text(rpc.read_text().replace("'/wallet/getblockbynum'","'/wallet/broadcasttransaction'"))
        with self.assertRaises(RuntimeError):self.verify(self.old,self.new)


if __name__=='__main__':unittest.main()
