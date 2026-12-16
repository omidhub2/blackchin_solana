const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const app=path.resolve(__dirname,'..'),local=Module.createRequire(path.join(app,'package.json')),ts=local('typescript');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){return resolve.call(this,name.startsWith('@/')?path.join(app,name.slice(2)):name,...args);};
for(const ext of ['.ts','.tsx'])Module._extensions[ext]=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);
const React=local('react'),{renderToStaticMarkup}=local('react-dom/server'),{QueryClient,QueryClientProvider}=local('@tanstack/react-query'),{I18nProvider}=require('../lib/i18n.tsx'),{EvmSecurity}=require('../components/evm-security.tsx');
test('Security renders shared section order and EVM network-specific fields without executing any mutation',()=>{
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 client.setQueryData(['tenants'],{items:[{id:'1',tenantCode:'omidhub',displayName:'Omidhub',status:'active',hdWallets:1,childWallets:3}]});client.setQueryData(['security'],{credentials:[]});client.setQueryData(['evm','bsc-mainnet','1','security-history'],{items:[]});
 const props={networkId:'bsc-mainnet',networkName:'BNB Smart Chain',symbol:'BNB',tenantId:'1',onTenant(){throw Error('must not change tenant during rendering');},assets:[{id:'bsc-mainnet:native',symbol:'BNB',kind:'native',decimals:18,enabled:true,contract_address:null}],policies:[],destinations:[],roots:[],accounts:[],reviews:[],canApprove:true,canWrite:true,loading:false,onRefresh(){throw Error('must not mutate during rendering');}};
 const html=renderToStaticMarkup(React.createElement(QueryClientProvider,{client},React.createElement(I18nProvider,null,React.createElement(EvmSecurity,props))));
 let index=-1;
 for(const key of ['registry','policies','controls','destinations','approvals','history','wallets']){const position=html.indexOf('data-security-section="'+key+'"');assert.ok(position>index,key);index=position;}
 assert.ok(html.includes('BNB Smart Chain'));assert.ok(html.includes('Tenant registry'));assert.ok(html.includes('Approved withdrawal destinations'));assert.ok(!html.includes('Solana public key'));
 const usd=renderToStaticMarkup(React.createElement(QueryClientProvider,{client},React.createElement(I18nProvider,null,React.createElement(EvmSecurity,{...props,policyMode:'network-usd',policies:[{tenant_id:'1',policy_mode:'network-usd',max_single_usd_micro:'100000000',daily_usd_micro:'500000000',max_fee:'10000000000000',version:'1',enabled:true,frozen:true}]}))));
 assert.ok(usd.includes('Maximum per withdrawal (USD)'));assert.ok(usd.includes('Daily total (USD)'));assert.ok(usd.includes('All supported assets'));assert.ok(!usd.includes('aria-label="Policy asset"'));
 client.clear();
});
