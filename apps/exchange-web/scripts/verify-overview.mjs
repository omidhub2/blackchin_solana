import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium'});
const page=await browser.newPage({viewport:{width:1440,height:1100}});
page.setDefaultTimeout(10000);
let writes=0,reads=0,pricesFail=false,balanceFail=false,mfa=true;
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/exchange/**',async route=>{
 const req=route.request(),url=new URL(req.url()),path=url.pathname;
 if(req.method()!=='GET')writes++;
 let body={};
 if(path.endsWith('/auth/session'))body={user:{id:'overview-test',name:'کاربر نمای کلی',email:'overview@example.test',mfaEnabled:mfa,status:'active'},csrf:'test-csrf'};
 else if(path.endsWith('/wallets'))body={roots:[],accounts:url.searchParams.get('networkId')==='bsc-mainnet'?[{id:'one',rootId:'bsc-mainnet',index:9,address:'0x1111111111111111111111111111111111111111',kind:'hd_child'}]:[]};
 else if(path.endsWith('/assets')){
  reads++;
  if(balanceFail)return route.fulfill({status:503,json:{error:'SERVICE_UNAVAILABLE'}});
  body={items:[
   {id:'bsc-mainnet:usdt',symbol:'USDT',name:'Tether',amount:'2',amountAtomic:'2000000',transferSupported:false},
   {id:'bsc-mainnet:twt',symbol:'TWT',name:'Trust Wallet',amount:'5',amountAtomic:'500000000',transferSupported:false},
   {id:'bsc-mainnet:bnb',symbol:'BNB',name:'BNB',amount:'0',amountAtomic:'0',transferSupported:false},
   {id:'bsc-mainnet:unknown',symbol:'UNKNOWN',name:'Unreadable',amount:null,amountAtomic:null,error:'Balance unavailable',transferSupported:false}
  ]};
 }
 await route.fulfill({json:body});
});
await page.route('**/api/market?*',route=>route.fulfill(pricesFail?{status:503,json:{error:'PROVIDER_UNAVAILABLE'}}:{json:{USDTTMN:{last:100000,change:1},BNBTMN:{last:60000000,change:-2}}}));
try{
 await page.goto('http://localhost:3114/#home');
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 await page.waitForFunction(()=>document.querySelector('.eo-metric strong')?.textContent.includes('۲۰۰٬۰۰۰'));
 assert.match(await page.locator('.eo-metric').first().innerText(),/برآورد ناقص است/,'Unpriced and unavailable assets must not be silently counted as zero');
 assert.equal(await page.locator('.eo-holding').count(),2);
 assert.equal(await page.getByRole('progressbar',{name:'گام‌های راه‌اندازی'}).getAttribute('aria-valuenow'),'3');
 assert.equal(writes,0,'Opening Overview must not create addresses or submit transactions');
 await fs.mkdir('test-artifacts',{recursive:true});
 await page.screenshot({path:'test-artifacts/exchange-overview-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'پنهان کردن موجودی نمای کلی'}).click();
 assert.match(await page.locator('.eo-ring-center bdi').innerText(),/••/);
 assert.equal(await page.locator('.eo-ring circle').count(),1,'Hidden balances must hide allocation shares too');
 assert.equal(await page.locator('.eo-receive code').innerText(),'••••••••••••');
 await page.getByRole('button',{name:'نمایش موجودی نمای کلی'}).click();
 const before=reads;
 await page.getByRole('button',{name:'به‌روزرسانی نمای کلی'}).click();
 await page.waitForFunction(()=>document.querySelector('.eo-metric strong')?.textContent.includes('۲۰۰٬۰۰۰'));
 await expect.poll(()=>reads,{message:'Manual refresh must refresh balances, not only wallet metadata'}).toBeGreaterThan(before);
 await page.locator('.network-tile[data-chain=ethereum]').click();
 await page.waitForFunction(()=>document.querySelector('.exchange-overview')?.dataset.network==='ethereum');
 await page.waitForFunction(()=>document.querySelector('.eo-metric strong')?.textContent==='—تومان');
 assert.equal(await page.locator('.eo-holding').count(),0,'Switching networks cannot leak previous balances');
 assert.equal(writes,0);
 await page.locator('.network-tile[data-chain=bsc]').click();
 await page.waitForFunction(()=>document.querySelector('.eo-metric strong')?.textContent.includes('۲۰۰٬۰۰۰'));
 pricesFail=true;
 await page.waitForFunction(()=>document.querySelector('.eo-market-row bdi')?.textContent.includes('—'),null,{timeout:10000});
 assert.equal(await page.locator('.eo-metric strong').first().textContent(),'—تومان','Unavailable prices must not produce a current valuation');
 pricesFail=false;
 balanceFail=true;
 await page.getByRole('button',{name:'به‌روزرسانی نمای کلی'}).click();
 await page.waitForFunction(()=>document.querySelector('.eo-services')?.textContent.includes('نیازمند بررسی'));
 assert.equal(await page.locator('.eo-metric strong').first().textContent(),'—تومان');
 balanceFail=false;
 await page.getByRole('button',{name:'به‌روزرسانی نمای کلی'}).click();
 await page.waitForFunction(()=>document.querySelector('.eo-metric strong')?.textContent.includes('۲۰۰٬۰۰۰'));
 await page.setViewportSize({width:390,height:844});
 await page.waitForTimeout(150);
 assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'Mobile main area must not overflow');
 await page.screenshot({path:'test-artifacts/exchange-overview-mobile.png',fullPage:true});
 await page.getByRole('button',{name:'Theme',exact:true}).click();
 assert.equal(await page.locator('.shell.light').count(),1);
 await page.screenshot({path:'test-artifacts/exchange-overview-light.png',fullPage:true});
 await page.setViewportSize({width:320,height:780});
 assert.equal(await page.locator('.eo-metric-compact strong').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1)),true,'Text metrics must fit on narrow mobile screens');
 assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 mfa=false;
 await page.reload();
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'),'1');
 assert.equal(writes,0,'Read-only overview cannot create a Child while MFA is absent');
 assert.deepEqual(errors,[]);
 console.log('Overview verified: partial valuation, owned balances, privacy, read-only navigation, balance refresh, network isolation, provider failures, MFA setup state and dark/light mobile layouts. Mock API only; no wallet or payment created.');
}catch(e){await page.screenshot({path:'test-artifacts/overview-failure.png',fullPage:true});throw e}finally{await browser.close()}
