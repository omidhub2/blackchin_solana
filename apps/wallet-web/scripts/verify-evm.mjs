// Local browser fixtures only: no wallet keys, network RPC or payment submission.
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
const origin=process.env.CORE_UI_TEST_URL??'http://127.0.0.1:3105';
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Local fixture server required');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),calls=[],errors=[];
  let canApprove=true;
  page.on('pageerror',error=>errors.push(error.message));
  await context.route('**/api/v1/dashboard/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname.replace('/api/v1/dashboard','');calls.push(path);
    let result={items:[]};
    if(path==='/stream')return route.fulfill({contentType:'text/event-stream',body:':fixture\n\n'});
    if(path==='/auth/session')result={user:{id:'fixture',displayName:'Fixture',email:'fixture@example.test',role:'admin',status:'active'},canSecondApprove:canApprove,csrfToken:'fixture'};
    else if(path==='/notifications')result={counts:{},items:[],watermark:null};
    else if(path==='/network')result={network:'mainnet-beta'};
    else if(path.includes('/evm-review/'))result={canApprove,items:[{id:'approval-fixture',tenant_id:'1',status:'pending',expires_at:new Date(Date.now()+900000).toISOString(),context:{networkId:path.includes('bsc')?'bsc-mainnet':'ethereum-mainnet',operation:'sign',amountAtomic:'100'}}]};
    else if(path.startsWith('/evm/')){
      const networkId=path.split('/')[2],body=request.postDataJSON(),operation=body.operation;
      if(networkId==='ethereum-sepolia')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'EVM_NETWORK_NOT_CONFIGURED',message:'This EVM network has not been configured. Solana remains available.'})});
      const native=networkId+':native',symbol=networkId==='bsc-mainnet'?'BNB':'ETH';
      if(operation==='health')result={ready:true,executionReady:true,workers:[{name:'scanner',status:'ok'}]};
      else if(operation==='assets')result={items:[{id:native,kind:'native',symbol,decimals:18,enabled:true},{id:networkId+':erc20:fixture',kind:'erc20',symbol:'USDT',decimals:6,contract_address:'0x'+'b'.repeat(40),enabled:true}]};
      else if(operation==='roots')result={items:[{id:'11111111-1111-4111-8111-111111111111',tenant_id:'1',label:networkId==='bsc-mainnet'?'BNB treasury':'Ethereum treasury',kind:'hd',status:'active',next_index:'1'}]};
      else if(operation==='accounts')result={items:[{id:'22222222-2222-4222-8222-222222222222',tenant_id:'1',root_id:'11111111-1111-4111-8111-111111111111',account_index:'0',address:'0x'+'a'.repeat(40),status:'active'}]};
      else if(operation==='balance')result={amount:body.input.assetId===native?'0.01':'1.234567',symbol:body.input.assetId===native?symbol:'USDT'};
    }
    await route.fulfill({contentType:'application/json',body:JSON.stringify(result)});
  });
  await page.goto(origin+'/wallets');
  await page.getByLabel('Active network').selectOption('ethereum-mainnet');
  await page.getByRole('heading',{name:'Ethereum treasury',exact:true}).waitFor();
  await page.getByText('Child 0',{exact:true}).waitFor();
  await page.getByText('0.01 ETH',{exact:true}).waitFor();
  await page.getByLabel('Balance asset').selectOption('ethereum-mainnet:erc20:fixture');
  await page.getByText('1.234567 USDT',{exact:true}).waitFor();
  const cut=calls.length;
  await page.getByLabel('Active network').selectOption('bsc-mainnet');
  await page.getByRole('heading',{name:'BNB treasury',exact:true}).waitFor();
  await page.getByText('0.01 BNB',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Ethereum treasury',exact:true}).count(),0);
  assert.equal(calls.slice(cut).some(path=>/^\/(wallets|hd-wallets|deposits|withdrawals|network|stream)$/.test(path)),false,'EVM must not call legacy Solana data endpoints');
  await page.getByRole('button',{name:'Receive Child 0'}).click();
  await page.getByRole('heading',{name:'Receive BNB on BNB Smart Chain'}).waitFor();
  await page.getByRole('button',{name:'Close',exact:true}).last().click();
  await page.getByRole('link',{name:/Independent approvals/}).first().click();
  await page.getByRole('button',{name:'Approve',exact:true}).waitFor();
  canApprove=false;
  // Switching networks remounts all network-scoped state; old review privileges cannot leak.
  await page.getByLabel('Active network').selectOption('ethereum-mainnet');
  await page.getByText('approval-fixture · Tenant 1',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Approve',exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Approve',exact:true}).count(),0);
  await page.getByLabel('Active network').selectOption('ethereum-sepolia');
  await page.getByText('This EVM network has not been configured. Solana remains available.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve',exact:true}).count(),0);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  console.log('PASS: Ethereum/BNB scope isolation, token precision, Child 0, receive QR, second-admin controls, unconfigured network and mobile layout. Fixtures only.');
}finally{await browser.close();}
