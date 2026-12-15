import { test, expect, type Page } from '@playwright/test';

const ROOT='7dc1760e-ec5e-45d6-9529-c7bf0b9258e4';
const ACCOUNT='781e7528-417c-4da0-80d5-e199e4c2c554';
const ADDRESS='0x60e03bb594f081bb827b5704d99a6575ecc35430';
const DEST='0x'+'b'.repeat(40);
const HASH='0x'+'a'.repeat(64);
const ID='410cf65d-76d4-4607-9a21-443b2208338e';

async function fixture(page:Page,reviewer:boolean,incomplete=false){
  const writes:{path:string;body:Record<string,unknown>}[]=[];
  const reads:string[]=[];
  const stamp=new Date().toISOString();
  const native={id:'bsc-mainnet:native',symbol:'BNB',kind:'native',decimals:18,enabled:true,contract_address:null};
  const token={id:'bsc-mainnet:erc20:'+DEST,symbol:'USDT',kind:'erc20',decimals:6,enabled:true,contract_address:DEST};
  let decision='pending';
  const deadline=new Date(Date.now()+900000).toISOString();
  await page.route('**/api/v1/dashboard/**',async route=>{
    const path=new URL(route.request().url()).pathname.replace('/api/v1/dashboard','');reads.push(path);
    let data:unknown={items:[],total:0};
    if(path==='/stream')return route.fulfill({contentType:'text/event-stream',body:': heartbeat\n\n'});
    if(path==='/auth/session')data={user:{id:'2',email:'admin@example.test',displayName:'Operator',role:'admin',status:'active'},canSecondApprove:reviewer};
    if(path==='/network')data={network:'mainnet-beta'};
    if(path==='/notifications')data={counts:{},items:[],watermark:null};
    if(path==='/independent-approvals/notifications')data={count:0,items:[]};
    if(path==='/tenants')data={items:[{id:'1',displayName:'Omidhub',tenantCode:'omidhub',status:'active'}]};
    if(path==='/evm-review/bsc-mainnet/requests')data={canApprove:reviewer,items:[{id:ID,tenant_id:'1',status:decision,expires_at:deadline,context:{networkId:'bsc-mainnet',chainId:'56',operation:'sign',rootId:ROOT,accountIndex:0,from:ADDRESS,to:DEST,asset:incomplete?null:token,amountAtomic:incomplete?null:'1000001'}}]};
    if(path==='/evm-review/bsc-mainnet/review'){
      writes.push({path,body:route.request().postDataJSON()});decision='approved';data={status:'approved'};
    }
    if(path==='/evm/bsc-mainnet/query'){
      const body=route.request().postDataJSON();
      if(body.operation==='health')data={ready:true,executionReady:true,withdrawalsEnabled:false,workers:[]};
      if(body.operation==='assets')data={items:[native,token]};
      if(body.operation==='roots')data={items:[{id:ROOT,label:'Omidhub BSC Mainnet',tenant_id:'1',kind:'hd',status:'active',next_index:'1',created_at:stamp}]};
      if(body.operation==='accounts')data={items:[{id:ACCOUNT,root_id:ROOT,tenant_id:'1',account_index:'0',address:ADDRESS,status:'active',is_hot:false,created_at:stamp}]};
      if(body.operation==='list'){
        if(body.input.resource==='withdrawals')data={items:[{id:ID,accountId:ACCOUNT,assetId:native.id,idempotencyKey:'test-withdrawal-pending',to:DEST,amountAtomic:'1000000000000',hash:null,status:'awaiting_authority',createdAt:stamp},{id:'failed-id',accountId:ACCOUNT,assetId:native.id,idempotencyKey:'test-withdrawal-failed',to:DEST,amountAtomic:'2000000000000',hash:null,status:'failed',errorCode:'UNSIGNED_AUTHORITY_EXPIRED',createdAt:stamp}]};
        else if(body.input.resource==='history')data={items:[{id:'1',withdrawal_id:ID,status:'awaiting_authority',error_code:null,created_at:stamp}]};
        else if(body.input.resource==='activity')data={items:[{id:'1',tenant_id:'1',event:'destination_registered',actor:'second-admin@example.test',details:{address:DEST,secret_envelope:'do-not-display'},created_at:stamp}]};
        else data={items:[{account_id:ACCOUNT,asset_id:native.id,counterparty:DEST,amount_atomic:'1',fee_atomic:'1050000000000',tx_hash:HASH,block_number:'26635372',direction:'deposit',status:'confirmed',created_at:stamp}]};
      }
    }
    if(path.endsWith('/execute'))writes.push({path,body:route.request().postDataJSON()});
    await route.fulfill({json:data});
  });
  await page.goto('/deposits');
  await page.getByRole('combobox',{name:'Active network'}).selectOption('bsc-mainnet');
  await expect(page.getByTestId('evm-chain-deposits')).toBeVisible();reads.length=0;
  return {writes,reads,deadline};
}

test('all five Chain pages share Solana tables, filters and details without exposing writes to read-only reviewers',async({page},testInfo)=>{
  const state=await fixture(page,false);
  const navigate=(label:string)=>page.getByRole('navigation',{name:'Network navigation'}).getByRole('link',{name:new RegExp('^'+label)}).click();
  await expect(page.getByRole('heading',{name:'Deposit Operations',exact:true})).toBeVisible();
  await expect(page.getByRole('columnheader',{name:'Counterparty',exact:true})).toBeVisible();
  await expect(page.getByRole('columnheader',{name:'Block',exact:true})).toBeVisible();
  await expect(page.getByText('0.000000000000000001 BNB',{exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'View transaction in explorer'})).toHaveAttribute('href','https://bscscan.com/tx/'+HASH);
  await page.getByRole('combobox',{name:'Status filter'}).selectOption('failed');
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByRole('combobox',{name:'Status filter'}).selectOption('all');
  await page.screenshot({path:testInfo.outputPath('01-deposits.png'),fullPage:true});
  await navigate('Withdrawals');
  await expect(page.getByRole('heading',{name:'Withdrawal Operations',exact:true})).toBeVisible();
  await expect(page.getByRole('columnheader',{name:'Idempotency key',exact:true})).toBeVisible();
  await expect(page.getByRole('columnheader',{name:'Signing stage',exact:true})).toBeVisible();
  await page.getByText('Stage history',{exact:true}).first().click();
  await expect(page.locator('details[open]').getByText(/Awaiting Authority/)).toBeVisible();
  await page.getByRole('combobox',{name:'Status filter'}).selectOption('failed');
  await expect(page.getByText('UNSIGNED_AUTHORITY_EXPIRED',{exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Tenant',exact:true}).selectOption('1');
  await expect(page.getByRole('button',{name:'New withdrawal',exact:true})).toBeDisabled();
  await page.screenshot({path:testInfo.outputPath('02-withdrawals.png'),fullPage:true});
  await navigate('Independent approvals');
  await expect(page.getByText(/Read-only access/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Approve and set expiry',exact:true})).toHaveCount(0);
  await expect(page.getByText(/1\.000001 USDT/)).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('03-approvals-reader.png'),fullPage:true});
  await navigate('Transactions');
  await expect(page.getByRole('heading',{name:'Transaction Explorer',exact:true})).toBeVisible();
  await expect(page.getByRole('columnheader',{name:'Fee',exact:true})).toBeVisible();
  await expect(page.getByText('0.00000105 BNB',{exact:true})).toBeVisible();
  await page.getByPlaceholder('Search',{exact:true}).fill(HASH);
  await expect(page.getByRole('table').getByText('0.000000000000000001 BNB',{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('04-transactions.png'),fullPage:true});
  await navigate('Activity logs');
  await expect(page.getByRole('heading',{name:'Activity Logs',exact:true})).toBeVisible();
  await expect(page.getByText('Destination Registered',{exact:true})).toBeVisible();
  await expect(page.getByText('do-not-display',{exact:true})).toHaveCount(0);
  await expect(page.getByText('second-admin@example.test',{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('05-activity.png'),fullPage:true});
  expect(state.writes).toEqual([]);
  expect(state.reads.some(path=>['/deposits','/withdrawals','/transactions','/activity'].includes(path))).toBe(false);
  await page.setViewportSize({width:390,height:844});
  for(const [label,title] of [['Deposits','Deposit Operations'],['Withdrawals','Withdrawal Operations'],['Independent approvals','Independent approvals'],['Transactions','Transaction Explorer'],['Activity logs','Activity Logs']]){
    await page.getByRole('button',{name:'Menu',exact:true}).click();
    await page.getByRole('complementary',{name:'Mobile navigation'}).getByRole('link',{name:new RegExp('^'+label)}).click();
    await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('mobile-'+label.replaceAll(' ','-')+'.png'),fullPage:true});
  }
});

test('designated reviewer uses inline local expiry and fresh MFA on the private network-scoped endpoint',async({page},testInfo)=>{
  const state=await fixture(page,true);
  await page.getByRole('navigation',{name:'Network navigation'}).getByRole('link',{name:/^Independent approvals/}).click();
  await expect(page.getByText(/You are the designated second administrator/)).toBeVisible();
  await page.getByRole('button',{name:'Approve and set expiry',exact:true}).click();
  const expiry=page.getByLabel('Signing permission expires at (local time)');
  await expect(expiry).toHaveAttribute('type','datetime-local');
  await page.getByLabel('Fresh dashboard Authenticator code').fill('123456');
  await page.screenshot({path:testInfo.outputPath('approve-inline.png'),fullPage:true});
  await page.getByRole('button',{name:'Confirm approval',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Decision recorded');
  expect(state.writes).toHaveLength(1);
  const request=state.writes[0];
  expect(request.path).toBe('/evm-review/bsc-mainnet/review');
  expect(request.body).toMatchObject({id:ID,tenantId:'1',action:'approve',totp:'123456'});
  expect(Date.parse(String(request.body.expiresAt))).toBeLessThanOrEqual(Date.parse(state.deadline));
  expect(state.writes.some(row=>row.path.endsWith('/execute'))).toBe(false);
});

test('incomplete signing details cannot be approved even by the designated reviewer',async({page})=>{
  const state=await fixture(page,true,true);
  await page.getByRole('navigation',{name:'Network navigation'}).getByRole('link',{name:/^Independent approvals/}).click();
  await expect(page.getByRole('button',{name:'Approve and set expiry',exact:true})).toBeDisabled();
  await expect(page.getByText('Complete signing details are unavailable. Approval is disabled.')).toBeVisible();
  expect(state.writes).toEqual([]);
});
