import { test, expect } from '@playwright/test';

const root='7dc1760e-ec5e-45d6-9529-c7bf0b9258e4';
const account='781e7528-417c-4da0-80d5-e199e4c2c554';
const address='0x60e03bb594f081bb827b5704d99a6575ecc35430';

test('EVM uses the dashboard layout, named HD/Child groups, exact amounts and network-scoped actions',async({page},testInfo)=>{
  const writes:string[]=[];
  await page.route('**/api/v1/dashboard/**',async route=>{
    const path=new URL(route.request().url()).pathname.replace('/api/v1/dashboard','');
    let data:unknown={items:[],total:0};
    if(path==='/stream')return route.fulfill({contentType:'text/event-stream',body:': heartbeat\n\n'});
    if(path==='/auth/session')data={user:{id:'2',email:'admin@example.test',displayName:'Operator',role:'admin',status:'active'},canSecondApprove:true};
    if(path==='/network')data={network:'mainnet-beta'};
    if(path==='/notifications')data={counts:{},items:[],watermark:null};
    if(path==='/independent-approvals/notifications')data={count:0,items:[]};
    if(path==='/tenants')data={items:[{id:'1',displayName:'Omidhub',tenantCode:'omidhub',status:'active'}]};
    if(path.includes('/evm-review/'))data={items:[],canApprove:false};
    if(path==='/evm/bsc-mainnet/query'){
      const body=route.request().postDataJSON();
      if(body.operation==='health')data={ready:true,executionReady:true,withdrawalsEnabled:false,workers:[{name:'scanner',status:'ok',last_success:new Date().toISOString(),last_error:null}]};
      if(body.operation==='assets')data={items:[{id:'bsc-mainnet:native',symbol:'BNB',kind:'native',decimals:18,enabled:true,contract_address:null}]};
      if(body.operation==='roots')data={items:[{id:root,label:'Omidhub BSC Mainnet',tenant_id:'1',kind:'hd',status:'active',next_index:'3'}]};
      if(body.operation==='accounts')data={items:[0,1,2].map(index=>({id:index===0?account:`account-${index}`,root_id:root,tenant_id:'1',account_index:String(index),address:index===0?address:`0x${String(index).repeat(40)}`,status:'active',is_hot:false}))};
      if(body.operation==='balance')data={amount:body.input.accountId===account?'0.00232633':'0',symbol:'BNB'};
      if(body.operation==='list')data=body.input.resource==='withdrawals'?{items:[{accountId:account,assetId:'bsc-mainnet:native',to:'0x'+'a'.repeat(40),amountAtomic:'2326330000000000',hash:'0x'+'f'.repeat(64),status:'completed',createdAt:'2026-12-15T11:30:26.019Z'}]}:{items:[{account_id:account,asset_id:'bsc-mainnet:native',counterparty:'0x'+'a'.repeat(40),amount_atomic:'2326330000000000',tx_hash:'0x'+'f'.repeat(64),direction:'deposit',status:'confirmed',created_at:'2026-12-15T11:30:26.019Z'}]};
    }
    if(path.endsWith('/execute'))writes.push(path);
    await route.fulfill({json:data});
  });
  await page.goto('/hd-wallets');
  await page.getByRole('combobox',{name:'Active network'}).selectOption('bsc-mainnet');
  await expect(page.getByRole('heading',{name:'HD wallets',exact:true})).toBeVisible();
  await expect(page.getByRole('navigation',{name:'Network navigation'}).getByText('Operations',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Omidhub BSC Mainnet',exact:true})).toBeVisible();
  await expect(page.getByText('Child 0',{exact:true})).toBeVisible();
  await expect(page.getByText('Child 2',{exact:true})).toBeVisible();
  await expect(page.getByText('0.00232633 BNB',{exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Tenant',exact:true}).selectOption('1');
  await expect(page.getByRole('button',{name:'New HD wallet'})).toBeEnabled();
  await page.getByRole('button',{name:'Receive Child 0',exact:true}).click();
  await expect(page.getByText(address,{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation',{name:'Network navigation'}).getByRole('link',{name:'Deposits',exact:true}).click();
  await expect(page.getByRole('columnheader',{name:'Amount',exact:true})).toBeVisible();
  await expect(page.getByText('0.00232633 BNB',{exact:true})).toBeVisible();
  await expect(page.getByText('amount atomic',{exact:true})).toHaveCount(0);
  await expect(page.getByText('2326330000000000',{exact:true})).toHaveCount(0);
  await page.getByRole('navigation',{name:'Network navigation'}).getByRole('link',{name:'Withdrawals',exact:true}).click();
  await expect(page.getByRole('button',{name:'New withdrawal'})).toBeDisabled();
  await page.screenshot({path:testInfo.outputPath('desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Menu',exact:true}).click();
  await page.getByRole('complementary',{name:'Mobile navigation'}).getByRole('link',{name:'Child wallets',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Child wallets',exact:true})).toBeVisible();
  await expect(page.getByText('Child 1',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('mobile.png'),fullPage:true});
  expect(writes).toEqual([]);
});
