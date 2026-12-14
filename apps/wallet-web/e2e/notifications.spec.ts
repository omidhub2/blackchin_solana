import {test,expect} from '@playwright/test';

test('menu badges and bell show real queue totals; reading updates never clears pending approvals',async({page})=>{
  let pending=2;
  await page.route('**/api/v1/dashboard/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname.replace('/api/v1/dashboard','');
    if(path==='/stream')return route.fulfill({contentType:'text/event-stream',body:': heartbeat\n\n'});
    let data:unknown={items:[],total:0};
    if(path==='/auth/session')data={user:{id:'2',email:'admin2@example.com',displayName:'Second admin',role:'admin',status:'active'},canSecondApprove:true};
    if(path==='/network')data={network:'mainnet-beta'};
    if(path==='/notifications')data={counts:url.searchParams.has('deposits')?{}:{deposits:1},
      items:url.searchParams.has('deposits')?[]:[{id:'outbox:1',category:'deposits',eventType:'deposit.credited',tenantId:'1',payload:{amountLamports:'1000000'},createdAt:'2026-12-13T18:00:00.000Z'}],
      watermark:'2026-12-13T18:00:00.000123Z',retentionDays:7};
    if(path==='/independent-approvals/notifications')data={count:pending,canApprove:true,items:Array.from({length:pending},(_,i)=>({reference:`withdrawal-review-${i}`,created_at:'2026-12-13T18:00:00Z',expires_at:'2026-12-13T18:15:00Z',context:{tenantId:'1',lamports:1000000}}))};
    await route.fulfill({json:data});
  });
  await page.goto('/activity');
  const bell=page.getByRole('button',{name:'Notifications: 3 unread or awaiting review',exact:true});
  await expect(bell).toBeVisible();
  await expect(page.getByRole('link',{name:/Independent approvals.*2 requests awaiting approval/i})).toBeVisible();
  await bell.click();
  const panel=page.getByRole('dialog',{name:'Notifications',exact:true});
  await expect(panel.getByText('Deposit credited',{exact:true})).toBeVisible();
  await expect(panel.getByText('withdrawal-review-0',{exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'Mark updates read'}).click();
  await expect(page.getByRole('button',{name:'Notifications: 2 unread or awaiting review',exact:true})).toBeVisible();
  await expect(panel.getByText('Deposit credited',{exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Notifications: 2 unread or awaiting review',exact:true})).toBeFocused();
  await page.reload();
  await expect(page.getByRole('button',{name:'Notifications: 2 unread or awaiting review',exact:true})).toBeVisible();
  pending=0;
  await page.reload();
  await expect(page.getByRole('button',{name:'Notifications',exact:true})).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Notifications',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Notifications',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
