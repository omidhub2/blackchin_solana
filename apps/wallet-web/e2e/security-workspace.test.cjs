const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),ts=require('typescript');
const root=path.resolve(__dirname,'../../..');
const parse=(source)=>ts.createSourceFile('security.tsx',source,99,true,ts.ScriptKind.TSX);
const sourcePath='apps/wallet-web/app/(dashboard)/security/page.tsx';
const baseline=cp.execFileSync('git',['-c','safe.directory='+root.replaceAll('\\','/'),'show','ad589e76c9c1ca09fc93a1b85cae9c525cafee97:'+sourcePath],{cwd:root,encoding:'utf8'});
const current=fs.readFileSync(path.join(root,sourcePath),'utf8');
function controller(source){const ast=parse(source),fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='SecurityPage');return fn.body.statements.filter(n=>!ts.isReturnStatement(n)).filter(n=>{if(!ts.isVariableStatement(n))return true;const names=n.declarationList.declarations.map(d=>ts.isArrayBindingPattern(d.name)?d.name.elements[0].name.getText(ast):d.name.getText(ast));return !names.some(name=>['createTenantMutation','tenantStatusMutation','newTenantCode','newTenantName','newTenantPurpose','mutationError'].includes(name));}).map(n=>n.getText(ast).replace(/\r\n/g,'\n'));}
test('shared Security refactor preserves all Solana policy, freeze, destination, approval and credential controller statements',()=>assert.deepEqual(controller(current),controller(baseline)));
test('Solana and EVM render the same Security workspace, registry and policy dialog with network-specific adapters',()=>{
 const evm=fs.readFileSync(path.join(root,'apps/wallet-web/components/evm-security.tsx'),'utf8');
 for(const component of ['SecurityWorkspace','SecurityTenantRegistry','SecurityPolicyDetails']){assert.ok(current.includes('<'+component));assert.ok(evm.includes('<'+component));}
 for(const section of ['dialogs','registry','policies','controls','destinations','approvals','history','notice','wallets']){assert.match(current,new RegExp(section+':'));assert.match(evm,new RegExp(section+':'));}
 assert.ok(evm.includes('${networkApi(p.networkId,true)}/policy'));assert.ok(evm.includes('${networkApi(p.networkId,true)}/destination'));
 assert.ok(!evm.includes('/withdrawal-policy'));assert.ok(evm.includes('Not available for this network'));
});
