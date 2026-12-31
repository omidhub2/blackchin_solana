import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chromium'}),page=await browser.newPage({viewport:{width:1440,height:1050}});
let logged=false;const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/**',async route=>{
 const request=route.request(),path=new URL(request.url()).pathname;assert.ok(path.startsWith('/api/management/'));
 let body={items:[]};
 if(path.endsWith('/auth/login')){assert.equal(request.postDataJSON().email,'staff@example.invalid');logged=true;body={user:{status:'active'},csrf:'staff-csrf'}}
 if(path.endsWith('/auth/session'))body=logged?{user:{status:'active'},csrf:'staff-csrf'}:{user:null};
 if(path.endsWith('/admin/session'))body={user:{id:'staff',email:'staff@example.invalid',role:'administrator'}};
 if(path.endsWith('/overview'))body={summary:{users:3,addresses:4,tickets:1,requests:0,verifications:1},networks:{items:[{id:'bsc-mainnet',rootConfigured:true},{id:'solana-mainnet',rootConfigured:true}]}};
 if(path.endsWith('/analytics'))body={items:[{day:'2027-01-01',customers:3,addresses:4,tickets:1}]};
 if(path.endsWith('/users'))body={items:[{id:'customer-id',email:'customer@example.invalid',display_name:'Customer',status:'active',addresses:1}],hasMore:false};
 if(path.endsWith('/assets'))body={items:[{networkId:'bsc-mainnet',address:'public-fixture',accountIndex:'1',items:[{id:'native',symbol:'BNB',amount:null}]}]};
 if(path.endsWith('/orders'))body={items:[],available:false,message:'موتور معاملات هنوز متصل نیست.'};
 await route.fulfill({json:body});
});
try{
 await page.goto('http://127.0.0.1:3120/');
 await expect(page.getByRole('heading',{name:'ورود مستقل کارکنان'})).toBeVisible();
 await page.getByPlaceholder('ایمیل مدیریت').fill('staff@example.invalid');await page.getByPlaceholder('رمز مستقل مدیریت').fill('synthetic-test-password');await page.getByPlaceholder('کد Authenticator').fill('123456');
 await page.getByRole('button',{name:'ورود به مرکز مدیریت',exact:true}).click();
 await expect(page.getByRole('heading',{name:'روند عضویت مشتریان'})).toBeVisible();
 await page.screenshot({path:new URL('../../../build/management-desktop.png',import.meta.url).pathname.replace(/^\/([A-Z]:)/,'$1'),fullPage:true});
 await page.getByRole('button',{name:'کاربران و دارایی‌ها',exact:true}).click();await expect(page.getByText('customer@example.invalid')).toBeVisible();
 await page.getByRole('button',{name:'دارایی‌های هسته',exact:true}).click();await expect(page.getByText('نامشخص',{exact:true})).toBeVisible();await page.getByRole('button',{name:'بستن',exact:true}).click();
 await page.getByRole('button',{name:'سفارش‌ها',exact:true}).click();await expect(page.getByText('موتور معاملات هنوز متصل نیست.')).toBeVisible();
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
 console.log('Independent staff login, overview charts, customer asset scope, disconnected financial source and mobile layout verified.');
}finally{await browser.close()}
