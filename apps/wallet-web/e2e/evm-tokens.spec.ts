import {test,expect,type Page} from '@playwright/test';
const CONTRACT='0x'+'b'.repeat(40),OTHER='0x'+'c'.repeat(40),HASH='0x'+'a'.repeat(64);
async function fixture(page:Page,reviewer=true){
  const writes:{path:string;body:Record<string,unknown>}[]=[];
  const assets:{id:string;symbol:string;kind:string;decimals:number;enabled:boolean;contract_address:string|null}[]=[{id:'bsc-mainnet:native',symbol:'BNB',kind:'native',decimals:18,enabled:true,contract_address:null}];
  await page.route('**/api/v1/dashboard/**',async route=>{
    const path=new URL(route.request().url()).pathname.replace('/api/v1/dashboard','');let data:unknown={items:[],total:0};
    if(path==='/stream')return route.fulfill({contentType:'text/event-stream',body:': heartbeat\n\n'});
    if(path==='/auth/session')data={user:{id:'2',email:'second@example.test',displayName:'Second admin',role:'admin',status:'active'},canSecondApprove:reviewer};
    if(path==='/network')data={network:'mainnet-beta'};
    if(path==='/notifications')data={counts:{},items:[],watermark:null};
    if(path==='/independent-approvals/notifications')data={count:0,items:[]};
    if(path.startsWith('/evm-review/')&&path.endsWith('/requests'))data={items:[],canApprove:reviewer};
    if(path==='/evm/bsc-mainnet/query'){
      const body=route.request().postDataJSON();
      if(body.operation==='health')data={ready:true,executionReady:true,withdrawalsEnabled:false,workers:[]};
      if(body.operation==='assets')data={items:assets};
    }
    if(path==='/evm-review/bsc-mainnet/token-preview'){
      const body=route.request().postDataJSON();
      writes.push({path,body});
      data={networkId:'bsc-mainnet',chainId:'56',contract:body.contract,name:'Custom Eight Decimal Token',symbol:'CUSTOM',decimals:8,codeHash:HASH,registered:false,enabled:false,canEnable:true,identityChanged:false};
    }
    if(path==='/evm-review/bsc-mainnet/token'){
      const body=route.request().postDataJSON();writes.push({path,body});data={enabled:true};
      assets.push({id:'bsc-mainnet:erc20:'+CONTRACT,symbol:'CUSTOM',kind:'erc20',decimals:8,enabled:true,contract_address:CONTRACT});
    }
    await route.fulfill({json:data});
  });
  await page.goto('/network');await page.getByRole('combobox',{name:'Active network'}).selectOption('bsc-mainnet');
  await expect(page.getByRole('heading',{name:/Network assets/})).toBeVisible();return writes;
}
test('custom token discovery binds network and contract; import needs explicit MFA and refreshes assets',async({page},info)=>{
  const writes=await fixture(page);
  await page.getByRole('button',{name:'Import token',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Import custom token'});
  await dialog.getByLabel('Token contract address').fill(CONTRACT);
  await dialog.getByRole('button',{name:'Inspect token',exact:true}).click();
  await expect(dialog.getByText('Custom Eight Decimal Token',{exact:true})).toBeVisible();
  await expect(dialog.getByText('8',{exact:true})).toBeVisible();
  await dialog.getByLabel('Token contract address').fill(OTHER);
  await expect(dialog.getByTestId('token-preview')).toHaveCount(0);
  await dialog.getByLabel('Token contract address').fill(CONTRACT);
  await dialog.getByRole('button',{name:'Inspect token',exact:true}).click();
  await expect(dialog.getByTestId('token-preview')).toBeVisible();
  // A background role refresh must not unmount the modal and discard its input.
  await dialog.getByLabel('Fresh Authenticator code').fill('654321');
  await page.waitForTimeout(5500);
  await expect(dialog.getByLabel('Fresh Authenticator code')).toHaveValue('654321');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:info.outputPath('custom-token-mobile.png'),fullPage:true});
  await dialog.getByRole('button',{name:'Import token',exact:true}).click();
  await expect(dialog.getByRole('status')).toContainText('Token saved');
  expect(writes.filter(row=>row.path.endsWith('/token'))).toEqual([{path:'/evm-review/bsc-mainnet/token',body:{contract:CONTRACT,symbol:'CUSTOM',decimals:8,expectedCodeHash:HASH,enabled:true,totp:'654321'}}]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Search network tokens').fill('CUSTOM');
  await expect(page.getByText('CUSTOM',{exact:true})).toBeVisible();
});
test('non-reviewers can search assets but cannot import or manage tokens',async({page})=>{
  await fixture(page,false);
  await expect(page.getByRole('button',{name:'Import token',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Manage token',exact:true})).toHaveCount(0);
  await page.getByLabel('Search network tokens').fill('not-found');
  await expect(page.getByText('No matching tokens.',{exact:false})).toBeVisible();
});
