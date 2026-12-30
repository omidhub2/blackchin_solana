import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium'}),page=await browser.newPage({viewport:{width:1440,height:1000}});
page.setDefaultTimeout(10000);
const networks=['bsc','ethereum','polygon','solana','tron','ton'],symbols={bsc:'BNB',ethereum:'ETH',polygon:'POL',solana:'SOL',tron:'TRX',ton:'GRAM'};
let financialReads=0,writes=0,history=true;
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/exchange/**',async route=>{
 const req=route.request(),url=new URL(req.url()),path=url.pathname;if(req.method()!=='GET')writes++;
 const network=(url.searchParams.get('networkId')??'bsc-mainnet').replace('-mainnet','');let data={};
 if(path.endsWith('/auth/session'))data={user:{id:'network-order-test',name:'کاربر اکسچنج',email:'orders@example.test',status:'active',mfaEnabled:true},csrf:'test'};
 else if(path.endsWith('/orders'))data={executionEnabled:false,historyAvailable:history,items:history?[{id:'order-1',pair:'BNB/USDT',baseAsset:'BNB',quoteAsset:'USDT',side:'buy',type:'limit',status:'open',amount:'1',filledAmount:'0.2',price:'600',total:'600',fee:null,feeAsset:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},{id:'order-2',pair:'ETH/TMN',baseAsset:'ETH',quoteAsset:'TMN',side:'sell',type:'market',status:'filled',amount:'0.1',filledAmount:'0.1',price:null,total:'10000000',fee:'10000',feeAsset:'TMN',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}]:[]};
 else if(path.endsWith('/networks'))data={items:networks.map(n=>({id:n+'-mainnet',rootConfigured:true}))};
 else if(path.endsWith('/wallets')){financialReads++;data={roots:[{id:network+'-mainnet',state:'active'}],accounts:[]}}
 else if(path.endsWith('/assets')){financialReads++;data={networkId:network+'-mainnet',rootConfigured:true,items:[{id:network+'-mainnet:native',symbol:symbols[network],name:symbols[network],kind:'native',visible:true,transferSupported:false},{id:network+'-mainnet:usdt',symbol:'USDT',name:'Tether',kind:'token',visible:true,transferSupported:false}]}}
 await route.fulfill({json:data});
});
await page.route('**/api/market?*',r=>r.fulfill({json:{}}));
try{
 await page.goto('http://localhost:3114/#orders');await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 await expect(page.locator('.op-table tbody tr')).toHaveCount(2);assert.equal(await page.locator('.network-picker').count(),0);assert.equal(financialReads,0);
 await page.getByRole('button',{name:'جزئیات',exact:true}).first().click();await page.getByRole('region',{name:'جزئیات سفارش'}).waitFor();
 assert.match(await page.locator('.op-details').innerText(),/order-1/);
 await page.getByLabel('جستجوی سفارش‌ها').fill('ETH');await expect(page.locator('.op-table tbody tr')).toHaveCount(1);
 await page.getByLabel('جستجوی سفارش‌ها').fill('');await page.locator('.sp-filter-tabs').getByRole('button',{name:'باز',exact:true}).click();await expect(page.locator('.op-table tbody tr')).toHaveCount(1);
 await fs.mkdir('test-artifacts',{recursive:true});await page.screenshot({path:'test-artifacts/orders-desktop.png',fullPage:true});
 history=false;await page.getByRole('button',{name:'به‌روزرسانی سفارش‌ها'}).click();await expect(page.locator('.op-table tbody tr')).toHaveCount(0);assert.match(await page.locator('.op-service-note').innerText(),/هنوز متصل نیست/);
 await page.locator('aside').getByRole('link',{name:'دعوت دوستان',exact:true}).click();await page.locator('.cp-referral-hero').waitFor();assert.equal(await page.locator('.network-picker').count(),0);assert.equal(financialReads,0);
 await page.locator('aside').getByRole('link',{name:'دارایی‌ها',exact:true}).click();
 for(const n of networks){await page.locator('.network-tile[data-chain='+n+']').click();await expect(page.locator('.overview-asset-row')).toHaveCount(2);await expect(page.locator('.overview-asset-row').first()).toContainText(symbols[n]);assert.match(await page.locator('.overview-connection').innerText(),/HD این شبکه متصل/);assert.match(await page.locator('.overview-row-amount').first().innerText(),/هنوز آدرس ندارید/)}
 assert.equal(writes,0,'Network/catalog browsing cannot allocate a Child');
 await page.setViewportSize({width:390,height:844});assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 await page.evaluate(()=>location.hash='orders');await page.locator('.op-page').waitFor();assert.equal(await page.locator('.network-picker').count(),0);assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Orders must not overflow the viewport');
 await page.screenshot({path:'test-artifacts/orders-mobile.png',fullPage:true});assert.deepEqual(errors,[]);
 console.log('Network/order UI verified: six catalogs without preallocated addresses, no allocation on browse, orders filters/details, honest unavailable history, no networks in orders/invite and mobile layout. Mock API only.');
}catch(e){await page.screenshot({path:'test-artifacts/networks-orders-failure.png',fullPage:true});throw e}finally{await browser.close()}
