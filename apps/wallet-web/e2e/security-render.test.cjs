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

test('Polygon, Ethereum, BSC and TRON render every shared Operations, Chain and Platform route with their own network data',()=>{
 let activePath='/';const originalLoad=Module._load;
 Module._load=function(name,...args){if(name==='next/navigation')return {usePathname:()=>activePath};return originalLoad.call(this,name,...args);};
 const {EvmDashboard,evmNetworks}=require('../components/evm-dashboard.tsx'),{evmNavigation}=require('../components/evm-presentation.tsx');
 Module._load=originalLoad;
 assert.deepEqual(evmNetworks.map(row=>row.id),['ton-mainnet','polygon-mainnet','tron-mainnet','ethereum-mainnet','bsc-mainnet']);
 const paths=evmNavigation.flatMap(group=>group.items.map(([href])=>href));assert.equal(paths.length,16);
 for(const network of [{id:'ton-mainnet',name:'TON',symbol:'GRAM',chainId:'-239'},{id:'polygon-mainnet',name:'Polygon',symbol:'POL',chainId:'137'},{id:'tron-mainnet',name:'TRON',symbol:'TRX',chainId:'Mainnet'},{id:'ethereum-mainnet',name:'Ethereum',symbol:'ETH',chainId:'1'},{id:'bsc-mainnet',name:'BNB Smart Chain',symbol:'BNB',chainId:'56'}]){
  const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
  client.setQueryData(['evm-tenants'],{items:[]});client.setQueryData(['tenants'],{items:[]});client.setQueryData(['security'],{credentials:[]});
  client.setQueryData(['evm',network.id,'health'],{ready:true,executionReady:true,withdrawalsEnabled:true,policyMode:'network-usd',workers:[]});
  client.setQueryData(['evm',network.id,'assets'],{items:[{id:network.id+':native',symbol:network.symbol,kind:'native',decimals:network.id==='ton-mainnet'?9:network.id==='tron-mainnet'?6:18,enabled:true,contract_address:null}]});
  for(const name of ['roots','accounts','deposits','withdrawals','transactions','activity','policies','destinations','security-history'])client.setQueryData(['evm',network.id,'',name],{items:[]});
  client.setQueryData(['evm',network.id,'reviews'],{items:[],canApprove:true});
  if(network.id==='tron-mainnet'){
   const root={id:'root-tron',tenant_id:'1',label:'TRON Root',kind:'hd',status:'active',next_index:'3'};
   const addresses=['TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7','TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t','T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'];
   const accounts=addresses.map((address,index)=>({id:'child-'+index,tenant_id:'1',root_id:root.id,account_index:String(index),address,status:'active',is_hot:false}));
   client.setQueryData(['evm',network.id,'','roots'],{items:[root]});client.setQueryData(['evm',network.id,'','accounts'],{items:accounts});
   for(const account of accounts)client.setQueryData(['evm',network.id,'1','balance',account.id,network.id+':native'],{amount:'0',symbol:'TRX',activated:false});
  }
  for(const path of paths){activePath=path;
   const html=renderToStaticMarkup(React.createElement(QueryClientProvider,{client},React.createElement(I18nProvider,null,React.createElement(EvmDashboard,{networkId:network.id,onNetworkChange(){throw Error('unexpected network mutation');},session:{user:{role:'admin',displayName:'Reviewer'}},onLogout(){throw Error('unexpected logout');}},React.createElement('span',null,'Shared platform page')))));
   assert.ok(html.includes(network.name),network.id+path);assert.ok(html.includes('Network navigation'));assert.ok(html.includes('aria-current="page"'),path);
   assert.ok(!html.includes('EVM_NETWORK_NOT_CONFIGURED'));assert.ok(!html.includes('Solana public key'));
   if(path==='/api-credentials'||path==='/settings')assert.ok(html.includes('Shared platform page'));
   if(network.id==='tron-mainnet'&&path==='/child-wallets'){for(const index of [0,1,2])assert.ok(html.includes('Child '+index));assert.ok(html.includes('Not activated on chain'));assert.ok(html.includes('195'));}
  }
  const usd=renderToStaticMarkup(React.createElement(QueryClientProvider,{client},React.createElement(I18nProvider,null,React.createElement(EvmSecurity,{networkId:network.id,networkName:network.name,symbol:network.symbol,tenantId:'1',onTenant(){},assets:[],policies:[],destinations:[],roots:[],accounts:[],reviews:[],canApprove:true,canWrite:true,loading:false,onRefresh(){},policyMode:'network-usd'}))));
  assert.ok(usd.includes((['ton-mainnet','tron-mainnet'].includes(network.id)?'Maximum network fee (':'Maximum gas fee (')+network.symbol+')'));assert.ok(usd.includes('One policy covers '+network.symbol+' and all supported tokens.'));
  if(['ETH','POL'].includes(network.symbol))assert.ok(!usd.includes('BNB'));
  client.clear();
 }
});


test('protocol presentation keeps TRON case, 195 paths, SUN precision and independent routes',()=>{
 const p=require('../components/network-protocol.ts');
 assert.equal(p.networkApi('tron-mainnet'),'/tron/tron-mainnet');assert.equal(p.networkApi('tron-mainnet',true),'/tron-review/tron-mainnet');
 for(const id of ['bsc-mainnet','ethereum-mainnet','polygon-mainnet']){assert.equal(p.networkApi(id),'/evm/'+id);assert.equal(p.networkApi(id,true),'/evm-review/'+id);}
 assert.equal(p.accountPath('tron-mainnet','2'),"m/44'/195'/0'/0/2");assert.equal(p.nativeDecimals('tron-mainnet'),6);
 const address='TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';assert.equal(p.addressShape('tron-mainnet',address),true);assert.equal(p.sameAddress('tron-mainnet',address,address.toLowerCase()),false);
 assert.equal(p.transactionUrl('tron-mainnet','a'.repeat(64)),'https://tronscan.org/#/transaction/'+'a'.repeat(64));
 assert.equal(p.transactionUrl('tron-mainnet','0x'+'a'.repeat(64)),null);
 const {EstimateSummary}=require('../components/evm-presentation.tsx');
 const html=renderToStaticMarkup(React.createElement(EstimateSummary,{networkId:'tron-mainnet',symbol:'TRX',value:{maxFeeAtomic:'1100000',energyRequired:'100',bandwidthBytes:'280',recipientActivated:false,resourceBudget:{activationFeeSun:'1000000'}}}));
 assert.ok(html.includes('1.1 TRX'));assert.ok(html.includes('Energy estimate'));assert.ok(html.includes('Bandwidth estimate'));assert.ok(!html.includes('Gas limit'));assert.ok(html.includes('Account activation fee'));assert.ok(html.includes('1 TRX'));assert.ok(html.includes('Recipient activated'));
});

test('TON uses an independent route, nano precision, checksum-aware addresses and hardened account paths',()=>{const p=require('../components/network-protocol.ts');assert.equal(p.networkApi('ton-mainnet'),'/ton/ton-mainnet');assert.equal(p.networkApi('ton-mainnet',true),'/ton-review/ton-mainnet');assert.equal(p.nativeDecimals('ton-mainnet'),9);assert.equal(p.accountPath('ton-mainnet','2'),"m/44'/607'/0'/0'/2'");assert.equal(p.addressShape('ton-mainnet','0:'+'11'.repeat(32)),true);assert.equal(p.addressShape('ton-mainnet','0x'+'11'.repeat(20)),false);assert.equal(p.transactionUrl('ton-mainnet','a'.repeat(64)),'https://tonviewer.com/transaction/'+'a'.repeat(64));});
