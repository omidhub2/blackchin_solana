import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({channel:'chromium'});
const page=await browser.newPage({viewport:{width:1440,height:1000}});
page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(10000);
let mapped=false,posts=0,mfa=true;
const user=()=>({id:'test-customer',name:'کاربر تست',email:'customer@example.test',mfaEnabled:mfa,status:'active'});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/exchange/**',async route=>{
 const path=new URL(route.request().url()).pathname;
 let body={};
 if(path.endsWith('/auth/session'))body={user:user(),csrf:'test-csrf'};
 else if(path.endsWith('/auth/mfa/setup'))body={uri:'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP',secret:'TEST-SETUP-ONLY'};
 else if(path.endsWith('/auth/mfa/verify')){mfa=true;body={user:user(),csrf:'test-csrf'}}
 else if(path.endsWith('/wallets'))body={roots:[{id:'bsc-mainnet',state:'active'}],accounts:mapped?[{id:'account-one',rootId:'bsc-mainnet',networkId:'bsc-mainnet',address:'0x1111111111111111111111111111111111111111',index:9,kind:'hd_child'}]:[]};
 else if(path.endsWith('/deposits/address')){posts++;assert.deepEqual(route.request().postDataJSON(),{networkId:'bsc-mainnet'});assert.equal(route.request().headers()['x-csrf-token'],'test-csrf');mapped=true;body={state:'completed',networkId:'bsc-mainnet',account:{id:'account-one',networkId:'bsc-mainnet',address:'0x1111111111111111111111111111111111111111',index:9}}}
 else if(path.endsWith('/assets'))body={items:[{id:'bsc-mainnet:usdt',symbol:'USDT',name:'Tether',amount:'2',amountAtomic:'2000000000000000000',transferSupported:false}]};
 await route.fulfill({json:body});
});
await page.route('**/api/market?*',route=>route.fulfill({json:{USDTTMN:{last:100000,change:1},BNBTMN:{last:60000000,change:2}}}));
try{
 await page.goto('http://localhost:3114/#deposit');
 await page.getByRole('heading',{name:'واریز به حساب شما'}).waitFor();
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 assert.equal(posts,0,'Opening the page must not allocate a Child without requesting an address');
 await page.getByRole('button',{name:'دریافت آدرس واریز',exact:true}).click();
 await page.getByText('آدرس آماده است',{exact:true}).waitFor();
 await fs.mkdir('test-artifacts',{recursive:true});
 await page.screenshot({path:'test-artifacts/customer-deposit-desktop.png',fullPage:true});
 assert.equal(posts,1);assert.equal(await page.getByRole('dialog').count(),0,'Deposit uses an inline address panel');
 await page.getByRole('link',{name:'برداشت',exact:true}).click();
 await page.getByRole('heading',{name:'برداشت از حساب شما'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'بررسی برداشت'}).isDisabled(),true);
 await page.getByRole('link',{name:'خرید و فروش سریع',exact:true}).click();
 await page.getByRole('heading',{name:'خرید و فروش سریع',exact:true,level:2}).waitFor();
 await page.locator('.cp-swap-block input').fill('200000');
 await page.waitForFunction(()=>document.querySelector('.cp-output bdi')?.textContent==='۲');
 await page.getByRole('link',{name:'پروفایل و احراز هویت',exact:true}).click();
 await page.screenshot({path:'test-artifacts/customer-profile-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'احراز هویت',exact:true}).click();
 await page.locator('input[name=legalName]').fill('کاربر تست');
 await page.locator('input[name=phone]').fill('09123456789');
 await page.getByRole('button',{name:'مشاهدهٔ مدارک لازم'}).click();
 assert.equal(await page.getByRole('button',{name:'ارسال مدارک هنوز فعال نیست'}).isDisabled(),true);
 await page.getByRole('link',{name:'امنیت',exact:true}).click();
 await page.getByRole('heading',{name:'امنیت و دسترسی'}).waitFor();
 await page.getByRole('link',{name:'دعوت دوستان',exact:true}).click();
 await page.locator('.cp-referral-hero img').waitFor();
 await page.waitForFunction(()=>document.querySelector('.cp-referral-hero img')?.naturalWidth>0);
 await fs.mkdir('test-artifacts',{recursive:true});
 await page.screenshot({path:'test-artifacts/customer-invite-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 for(const view of ['deposit','withdraw','convert','profile','security','invite']){
  await page.evaluate(view=>location.hash=view,view);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,`Page overflow: ${view}`);
  assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,`Main overflow: ${view}`);
 }
 await page.screenshot({path:'test-artifacts/customer-invite-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1000});
 mfa=false;
 await page.goto('http://localhost:3114/#security');
 await page.reload();
 await page.locator('.exchange-workspace[inert]').waitFor({state:'detached'});
 await page.getByRole('button',{name:'راه‌اندازی Authenticator'}).click();
 await page.locator('.cp-enrollment input').fill('123456');
 await page.getByRole('button',{name:'فعال‌سازی حساب',exact:true}).click();
 await page.locator('.cp-security-row').getByText('فعال',{exact:true}).waitFor();
 assert.equal(await page.locator('.cp-enrollment').count(),0,'Setup material is removed after enrollment');
 assert.equal(posts,1,'Enrollment must not allocate another deposit account');
 assert.deepEqual(errors,[]);
 console.log('Customer pages verified: inline single address allocation, disabled unsupported withdrawal, live indicative quote, KYC draft, security, referral artwork and mobile layout. Mock API only; no wallet or payment created.');
}catch(e){await page.screenshot({path:'test-artifacts/customer-pages-failure.png',fullPage:true});console.error(await page.locator('main').innerText());throw e}finally{await browser.close()}
