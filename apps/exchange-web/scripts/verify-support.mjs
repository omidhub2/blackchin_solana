import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium'}),page=await browser.newPage({viewport:{width:1440,height:1000}});
page.setDefaultTimeout(10000);
const id='11111111-2222-4333-8444-555555555555';let ticket,messages=[],financialReads=0,writes=0;
const seenKeys=new Set(),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/exchange/**',async route=>{
 const req=route.request(),url=new URL(req.url()),path=url.pathname;let result={};
 if(req.method()==='POST'){
  writes++;assert.equal(req.headers()['x-csrf-token'],'support-test-csrf');
  const body=req.postDataJSON();assert.equal(body.networkId,undefined,'Support cannot inherit a financial network');
  if(path.endsWith('/support/tickets')){
   seenKeys.add(body.requestKey);ticket={id,subject:body.subject,department:body.department,priority:body.priority,status:'open',version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};messages=[{id:'1',author:'customer',body:body.body,createdAt:ticket.createdAt}];result={ticket};
  }else if(path.endsWith('/messages')){assert.equal(body.expectedVersion,ticket.version);const message={id:String(messages.length+1),author:'customer',body:body.body,createdAt:new Date().toISOString()};messages.push(message);ticket={...ticket,version:ticket.version+1,status:'open'};result={ticket,message}}
  else if(path.endsWith('/status')){assert.equal(body.expectedVersion,ticket.version);ticket={...ticket,status:body.status,version:ticket.version+1};result={ticket}}
 }else if(path.endsWith('/auth/session'))result={user:{id:'support-test',name:'کاربر پشتیبانی',email:'support@example.test',mfaEnabled:true,status:'active'},csrf:'support-test-csrf'};
 else if(path.endsWith('/support/status'))result={enabled:true,attachmentsEnabled:false,staffReplyEnabled:false};
 else if(path.endsWith('/support/tickets')){const status=url.searchParams.get('status')??'all',search=url.searchParams.get('search')??'';result={items:ticket&&(status==='all'||ticket.status===status)&&ticket.subject.includes(search)?[ticket]:[],counts:{open:ticket?.status==='open'?1:0,answered:0,closed:ticket?.status==='closed'?1:0},hasMore:false}}
 else if(path.endsWith('/support/tickets/'+id))result={ticket,messages,hasOlder:false};
 else if(path.endsWith('/wallets')||path.includes('/assets'))financialReads++;
 await route.fulfill({json:result});
});
try{
 await page.goto('http://localhost:3114/#profile');
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 assert.equal(await page.locator('.network-picker').count(),0);
 await page.getByRole('button',{name:'احراز هویت',exact:true}).click();
 assert.equal(await page.locator('.network-picker').count(),0);
 await page.locator('aside').getByRole('link',{name:'امنیت',exact:true}).click();
 await page.getByRole('heading',{name:'امنیت و دسترسی'}).waitFor();
 assert.equal(await page.locator('.network-picker').count(),0);
 await page.locator('aside').getByRole('link',{name:'تیکت و پشتیبانی',exact:true}).click();
 await page.getByRole('button',{name:'تیکت جدید',exact:true}).waitFor();
 assert.equal(await page.locator('.network-picker').count(),0);
 await page.getByRole('button',{name:'تیکت جدید',exact:true}).click();
 await page.getByLabel('موضوع درخواست',{exact:true}).fill('پیگیری یک واریز');
 await page.getByLabel('بخش مربوط',{exact:true}).selectOption('deposit');
 await page.getByLabel('شرح درخواست',{exact:true}).fill('لطفاً وضعیت شناسه عمومی این درخواست را بررسی کنید.');
 await page.getByRole('button',{name:'ثبت تیکت',exact:true}).click();
 await page.getByRole('heading',{name:'پیگیری یک واریز'}).waitFor();
 await page.getByLabel('پیام جدید',{exact:true}).fill('<img src=x onerror=alert(1)> این یک پیام متنی است.');
 await page.getByRole('button',{name:'ارسال پیام',exact:true}).click();
 await expect(page.locator('.sp-message')).toHaveCount(2);
 assert.equal(await page.locator('.sp-message img').count(),0,'Message text must never be treated as HTML');
 await fs.mkdir('test-artifacts',{recursive:true});
 await page.screenshot({path:'test-artifacts/exchange-support-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'بستن تیکت',exact:true}).click();
 await page.getByRole('button',{name:'بازگشایی تیکت',exact:true}).waitFor();
 assert.equal(await page.getByLabel('پیام جدید').count(),0);
 await page.getByRole('button',{name:'بازگشایی تیکت',exact:true}).click();
 await page.getByLabel('پیام جدید').waitFor();
 await page.getByRole('button',{name:'فهرست تیکت‌ها',exact:true}).click();
 await page.getByLabel('جستجوی تیکت‌ها').fill('ناپیدا');
 await page.getByRole('heading',{name:'درخواستی با این فیلتر پیدا نشد'}).waitFor();
 await page.getByLabel('جستجوی تیکت‌ها').fill('');
 await page.locator('.sp-ticket').waitFor();
 await page.reload();
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 await page.locator('.sp-ticket').waitFor();
 await page.locator('.sp-ticket').click();
 await expect(page.locator('.sp-message')).toHaveCount(2);
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 await page.screenshot({path:'test-artifacts/exchange-support-mobile.png',fullPage:true});
 await page.locator('main').evaluate(el=>el.scrollTo(0,0));
 assert.equal(financialReads,0,'Account and support pages must not query financial network data');
 assert.equal(seenKeys.size,1);assert.equal(writes,4);assert.deepEqual(errors,[]);
 console.log('Support UI verified: no network picker or financial queries in profile/security/help; create, reply, escaped text, close/reopen, search, reload and mobile layout. Mock API; no production ticket submitted.');
}catch(e){await page.screenshot({path:'test-artifacts/support-failure.png',fullPage:true});throw e}finally{await browser.close()}
