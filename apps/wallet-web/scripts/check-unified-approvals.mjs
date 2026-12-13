// Production-build UI contract test; all API traffic is intercepted with fixtures.
import {chromium,expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':undefined});
const base=process.env.DASHBOARD_TEST_URL??'http://127.0.0.1:3101';
const contextData={tenantId:'1',publicKey:'E65AeeGhoAuyPnSD1Sz5tjWT89XKTm48EH7LRbo1kSv6',toPublicKey:'6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot',lamports:100000,network:'mainnet-beta',operation:'sign'};
await mkdir(new URL('../test-artifacts/',import.meta.url),{recursive:true});
try{
 for(const second of [false,true]){
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await context.addCookies([{name:'bc_dashboard_csrf',value:'c'.repeat(43),url:base}]);
  let decisions=0;const errors=[];
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/v1/dashboard/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   let body={items:[],lastEventId:0};
   if(path.endsWith('/auth/session'))body={user:{id:second?'2':'1',email:second?'admin2@example.com':'admin1@example.com',displayName:'Existing admin',role:'admin',status:'active'},canSecondApprove:second,expiresAt:new Date(Date.now()+600000).toISOString(),csrfToken:'c'.repeat(43)};
   if(path.endsWith('/independent-approvals/session'))body={email:second?'admin2@example.com':'admin1@example.com',canApprove:second};
   if(path.endsWith('/independent-approvals/requests'))body={items:[{reference:'withdrawal-browser-test-001',status:decisions?'approved':'pending',expires_at:new Date(Date.now()+900000).toISOString(),grant_expires_at:null,context:contextData}]};
   if(path.endsWith('/approve')){expect(second).toBe(true);const payload=request.postDataJSON();expect(payload.totp).toBe('123456');expect(Date.parse(payload.expiresAt)).toBeGreaterThan(Date.now());expect(request.headers()['x-csrf-token']).toBe('c'.repeat(43));decisions++;body={status:'approved'};}
   if(path.endsWith('/network'))body={network:'mainnet-beta'};
   if(path.endsWith('/stream'))return route.fulfill({status:200,contentType:'text/event-stream',body:': fixture\n\n'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.goto(base+'/independent-approvals');
  await expect(page.getByRole('heading',{name:'Independent approvals'})).toBeVisible();
  await expect(page.getByText('From: '+contextData.publicKey,{exact:false})).toBeVisible();
  await expect(page.getByText('mainnet-beta',{exact:true}).first()).toBeVisible();
  if(!second){await expect(page.getByRole('button',{name:'Approve and set expiry'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Reject',exact:true})).toHaveCount(0);}
  else{
   await page.getByRole('button',{name:'Approve and set expiry'}).click();
   await expect(page.getByRole('heading',{name:'Approve signing'})).toBeVisible();
   await page.locator('input[autocomplete="one-time-code"]').fill('123456');
   await page.getByRole('button',{name:'Confirm approval'}).click();
   await expect(page.getByRole('status').filter({hasText:'Decision recorded'})).toBeVisible();
   expect(decisions).toBe(1);
   await page.setViewportSize({width:390,height:844});
   await expect(page.getByRole('heading',{name:'Independent approvals'})).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }
  expect(errors).toEqual([]);
  await page.screenshot({path:new URL('../test-artifacts/unified-approvals-'+(second?'second':'first')+'.png',import.meta.url).pathname.replace(/^\/([A-Z]:)/,'$1'),fullPage:true});
  await context.close();
 }
 console.log('Unified review browser contracts passed: existing sessions, second-admin visibility, expiry/CSRF submission, Mainnet label and mobile width.');
}finally{await browser.close();}
