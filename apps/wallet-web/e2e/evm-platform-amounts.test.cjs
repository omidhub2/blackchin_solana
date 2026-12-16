const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../components/evm-platform.tsx'),'utf8');
const ast=ts.createSourceFile('platform.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const fn=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='policyAtomic');
const compiled=ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified,fn,ast),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const sandbox={exports:{}};vm.runInNewContext(compiled,sandbox);const atomic=sandbox.exports.policyAtomic;
test('policy form preserves exact native/token precision without floating point or silent rounding',()=>{
  assert.equal(atomic('0.000000000000000001',18),'1');
  assert.equal(atomic('123456789012345678.12345678',8),'12345678901234567812345678');
  assert.equal(atomic('0.000000001',9),'1');
  assert.equal(atomic('25',0),'25');
  for(const [value,decimals] of [['0.000000001',8],['-1',18],['0',18],['1e3',18],['1,000',18],[(2n**256n).toString(),0]])assert.throws(()=>atomic(value,decimals));
});
