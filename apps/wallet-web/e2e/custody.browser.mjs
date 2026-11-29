import { chromium, expect } from '@playwright/test';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const browser=await chromium.launch({headless:true});
const input=createInterface({input:process.stdin});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage();
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto('http://127.0.0.1:3001/hd-wallets');
  await expect(page).toHaveURL(/\/login$/);
  await page.locator('input[type=email]').fill('admin@test.invalid');
  await page.locator('input[type=password]').fill('wrong-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.locator('form')).toContainText(/Sign-in failed/i);
  await page.locator('input[type=password]').fill(process.env.CUSTODY_BROWSER_PASSWORD);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page).toHaveURL('http://127.0.0.1:3001/');
  await page.goto('http://127.0.0.1:3001/hd-wallets');
  await expect(page.getByText('Rust signer',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'Create HD Wallet',exact:true}).click();
  await page.getByPlaceholder('42',{exact:true}).fill('42');
  await page.getByPlaceholder('treasury',{exact:true}).fill('Browser remote integration');
  await page.getByRole('button',{name:'Create',exact:true}).click();
  await expect(page.locator('pre')).toBeVisible();
  const approval=JSON.parse(await page.locator('pre').innerText());
  const approved=once(input,'line');
  process.stdout.write(JSON.stringify({approval})+'\n');
  const [ack]=await approved;
  expect(ack).toBe('approved');
  await page.getByRole('button',{name:'Provision approved root',exact:true}).click();
  await expect(page.locator('pre')).toHaveCount(0);
  const row=page.getByRole('row').filter({hasText:'Browser remote integration'});
  await expect(row).toContainText('Rust signer');
  await expect(row).toContainText(/active/i);
  if(process.env.CUSTODY_BROWSER_ARTIFACT_DIR){
    mkdirSync(process.env.CUSTODY_BROWSER_ARTIFACT_DIR,{recursive:true});
    await page.screenshot({path:join(process.env.CUSTODY_BROWSER_ARTIFACT_DIR,'custody-desktop.png'),fullPage:true});
  }
  await page.goto('http://127.0.0.1:3001/webhooks');
  await expect(page.getByRole('status').filter({hasText:'Not running — registering a destination does not start delivery'})).toBeVisible();
  if(process.env.CUSTODY_BROWSER_ARTIFACT_DIR)await page.screenshot({path:join(process.env.CUSTODY_BROWSER_ARTIFACT_DIR,'webhook-status.png'),fullPage:true});
  await page.goto('http://127.0.0.1:3001/hd-wallets');
  await page.getByRole('button',{name:'FA',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('dir','rtl');
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole('button',{name:'Menu',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Menu',exact:true}).click();
  await expect(page.getByRole('link',{name:/کیف پول‌های HD/}).last()).toBeVisible();
  if(process.env.CUSTODY_BROWSER_ARTIFACT_DIR)await page.screenshot({path:join(process.env.CUSTODY_BROWSER_ARTIFACT_DIR,'custody-mobile-fa.png'),fullPage:true});
  expect(pageErrors).toEqual([]);
  await context.close();
  console.log(JSON.stringify({browser:'passed',engine:'Chromium',realApiAndRust:true,wrongPasswordRejected:true,
    sessionRedirect:true,remoteRootProvisioned:true,desktopViewport:1440,mobileViewport:390,persianRtl:true}));
}finally{input.close();await browser.close();}
