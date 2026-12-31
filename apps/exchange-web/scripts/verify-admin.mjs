import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chromium'});
const page=await browser.newPage({viewport:{width:1440,height:1000}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
let writes=0;
await page.route('**/api/exchange/**',async route=>{
 const path=new URL(route.request().url()).pathname;
 if(route.request().method()!=='GET')writes++;
 let body={};
 if(path.endsWith('/auth/session'))body={user:{id:'test'},csrf:'test-csrf'};
 if(path.endsWith('/admin/session'))body={user:{id:'test',email:'staff@example.invalid',role:'administrator'}};
 if(path.endsWith('/admin/overview'))body={summary:{users:1,addresses:1,tickets:0,requests:0,verifications:0},networks:{items:[{id:'bsc-mainnet',rootConfigured:true}]}};
 if(path.endsWith('/admin/users'))body={items:[{id:'11111111-1111-4111-8111-111111111111',email:'customer@example.invalid',display_name:'Customer',status:'active',addresses:1}],hasMore:false};
 if(path.endsWith('/assets'))body={items:[{networkId:'bsc-mainnet',address:'public-test-address',accountIndex:'1',items:[{id:'native',symbol:'BNB',amount:null}]}]};
 if(path.endsWith('/admin/tickets'))body={items:[]};
 await route.fulfill({json:body});
});
try{
 await page.goto(process.env.ADMIN_TEST_URL||'http://127.0.0.1:3112/admin');
 await expect(page.getByText('HD متصل')).toBeVisible();
 await page.getByRole('button',{name:'کاربران و دارایی‌ها',exact:true}).click();
 await expect(page.getByText('customer@example.invalid')).toBeVisible();
 await page.getByRole('button',{name:'دارایی‌های هسته',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();
 await expect(page.getByText('نامشخص',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'بستن',exact:true}).click();
 await page.getByRole('button',{name:'تیکت‌ها',exact:true}).click();
 await expect(page.getByText('موردی ثبت نشده است.')).toBeVisible();
 assert.equal(writes,0);assert.deepEqual(errors,[]);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('Admin desktop/mobile navigation, owned assets and unknown balances verified. No writes.');
}finally{await browser.close()}
