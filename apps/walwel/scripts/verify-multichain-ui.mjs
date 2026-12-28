// Deterministic browser fixtures. No live credentials, RPC calls or transfers.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {walletNetworks} from '../shared/networks.mjs';
import {tokenIconCatalog} from '../shared/token-icon-catalog.mjs';
const usdtContracts={
 'bsc-mainnet':'0x55d398326f99059ff775485246999027b3197955',
 'ethereum-mainnet':'0xdac17f958d2ee523a2206206994597c13d831ec7',
 'polygon-mainnet':'0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
 'tron-mainnet':'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
 'ton-mainnet':'0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe',
 'solana-mainnet':'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
};
const origin=process.env.WALWEL_UI_ORIGIN??'http://127.0.0.1:3103';
const output=new URL('../../../build/walwel-multichain-ui/',import.meta.url);await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true,channel:process.env.WALWEL_BROWSER_CHANNEL??'msedge'});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});let signedIn=false;const writes=[],errors=[],preferences=new Map();let confirmationPolls=0;let liveDeposit=false;const balanceReads=new Map();let checkingLaunch=false;const launchReads=[];
 const selectBalance=async value=>{await page.getByRole('button',{name:'Wallet and Child account',exact:true}).click();await page.locator('.mw-wallet-choice[data-value="'+value+'"]').click();};
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/walwel/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.slice('/api/walwel'.length),method=req.method();let body=req.postDataJSON(),result={};
  if(method==='POST')writes.push({path,body});
  if(checkingLaunch&&method==='GET'&&(path==='/wallets'||path==='/assets'||path.endsWith('/assets'))){launchReads.push({path,networkId:url.searchParams.get('networkId'),splashVisible:await page.locator('.wallet-splash').isVisible(),contentInert:await page.locator('.wallet-launch-content').getAttribute('inert')!==null});}
  const n=walletNetworks.find(n=>n.id===(url.searchParams.get('networkId')??body?.networkId))??walletNetworks[0],rootId='root-'+n.id;
  const address=n.family==='solana'?'E65AeeGhoAuyPnSD1Sz5tjWT89XKTm48EH7LRbo1kSv6':n.family==='tron'?'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7':'0x60e03bb594f081bb827b5704d99a6575ecc35430';
  const accountId='child-0-'+n.id;const nativeAtomic=(125n*10n**BigInt(n.decimals-2)).toString();
  const tokens=[{id:n.id+':native',symbol:n.symbol,name:n.name,kind:'native',decimals:n.decimals,contract:null,visible:true,transferSupported:true,amount:'1.25',amountAtomic:nativeAtomic},...(n.family==='solana'?[]:[{id:n.id+':usdt',symbol:'USDT',name:'Tether USD',kind:n.family==='tron'?'trc20':'erc20',decimals:6,contract:usdtContracts[n.id],visible:true,transferSupported:true,amount:'25.5',amountAtomic:'25500000'},{id:n.id+':usdc',symbol:'USDC',name:'USD Coin',kind:'erc20',decimals:6,contract:'0x'+'c'.repeat(40),visible:preferences.get(n.id+':usdc')??false,transferSupported:true,amount:'0',amountAtomic:'0'}])];
  if(n.family==='solana')tokens.push({id:n.id+':usdt',symbol:'USDT',name:'Tether USD',kind:'spl',decimals:6,contract:usdtContracts[n.id],visible:true,transferSupported:false,amount:'25.5',amountAtomic:'25500000'});
  if(n.family!=='solana')tokens.push({id:n.id+':zero',symbol:'ZERO',name:'Zero balance fixture',kind:'erc20',decimals:6,contract:'0x'+'d'.repeat(40),visible:true,transferSupported:true,amount:'0',amountAtomic:'0'});
  if(path.endsWith('/assets')&&path.startsWith('/accounts/')){
   const key=n.id+':'+path.split('/')[2];balanceReads.set(key,(balanceReads.get(key)??0)+1);
   if(liveDeposit&&n.id==='bsc-mainnet'&&path.includes('child-0-')){tokens[0].amount='2';tokens[0].amountAtomic='2000000000000000000';}
   if(n.id==='bsc-mainnet'&&path.includes('child-1-'))await new Promise(r=>setTimeout(r,500));
  }
  if(path==='/auth/session')await new Promise(r=>setTimeout(r,1400));
  if(path==='/auth/session')result={user:signedIn?{id:'fixture-user',name:'Omid',email:'fixture@example.com',status:'active',mfaEnabled:true}:null,csrf:'fixture-only',signupEnabled:true};
  else if(path==='/networks')result={currentNetworkId:'solana-mainnet',items:walletNetworks.map(r=>({...r,runtimeAvailable:true,withdrawalsEnabled:true}))};
  else if(path==='/wallets')result={networkId:n.id,executionEnabled:true,roots:[{id:rootId,label:'Everyday wallet',state:'active'},{id:'savings-'+n.id,label:'Savings',state:'active'}],accounts:[0,1].map(index=>({id:'child-'+index+'-'+n.id,rootId,label:'Everyday wallet',networkId:n.id,network:n.family==='solana'?'mainnet-beta':n.id,chain:n.family,address,index,kind:'hd_child',balanceAtomic:nativeAtomic,error:null}))};
  else if(path==='/assets')result={networkId:n.id,items:tokens};
  else if(path.endsWith('/assets')){if(n.id==='ethereum-mainnet')await new Promise(r=>setTimeout(r,150));result={networkId:n.id,accountId:path.split('/')[2],items:tokens};}
  else if(path.endsWith('/activity'))result={items:[{networkId:n.id,direction:'deposit',symbol:n.symbol,amount:'1.2345',hash:'0x'+'a'.repeat(64),explorerUrl:null,status:'confirmed',counterparty:address,createdAt:'2026-12-21T08:30:00Z'}]};
  else if(path==='/actions')result={items:[]};
  else if(path==='/assets/visibility'){preferences.set(body.assetId,body.visible);result={ok:true};}
  else if(path==='/transfers/prepare')result={id:'fixture-transfer',networkId:body.networkId,state:'prepared',estimate:{networkId:body.networkId,from:address,to:body.to,amount:body.amount,symbol:'USDT',feeAmount:'0.000021',nativeSymbol:n.symbol}};
  else if(path.endsWith('/confirm'))result={id:'fixture-transfer',state:'under_review',status:'awaiting_authority'};
  else if(path.startsWith('/actions/')){confirmationPolls++;result={id:'fixture-transfer',state:confirmationPolls>1?'completed':'under_review',result:{networkId:n.id,status:confirmationPolls>1?'completed':'awaiting_authority',hash:'0x'+'a'.repeat(64)}};}
  else if(path==='/auth/logout'){signedIn=false;result={ok:true};}
  else throw Error('Unhandled fixture request '+method+' '+path);
  if(liveDeposit&&n.id==='bsc-mainnet'&&path.endsWith('/activity')&&path.includes('child-0-'))result.items.unshift({networkId:n.id,direction:'deposit',symbol:'BNB',amount:'0.75',hash:'0x'+'e'.repeat(64),status:'confirmed',createdAt:'2026-12-27T09:30:00Z'});
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(result)});
 });
 await page.emulateMedia({colorScheme:'light'});
 const response=await page.goto(origin);await page.locator('.wallet-splash').waitFor();await page.screenshot({path:'build/walwel-splash.png'});await page.getByRole('heading',{name:'Welcome back.'}).waitFor();
 assert.match(response.headers()['content-security-policy'],/nonce-/);assert.doesNotMatch(response.headers()['content-security-policy'],/script-src[^;]*unsafe-inline/);
 assert.equal(balanceReads.size,0,'Anonymous splash must not request private wallet balances');
 signedIn=true;checkingLaunch=true;await page.reload();await page.getByRole('heading',{name:'Welcome back, Omid.'}).waitFor();checkingLaunch=false;
 for(const path of ['/wallets','/assets','/accounts/child-0-solana-mainnet/assets'])assert.ok(launchReads.some(read=>read.path===path&&read.networkId==='solana-mainnet'&&read.splashVisible&&read.contentInert),'Initial wallet data must load behind the splash: '+path);
 assert.equal(balanceReads.get('solana-mainnet:child-0-solana-mainnet'),1,'Removing the splash must preserve the prepared workspace and its balance cache');
 assert.equal(await page.locator('.mw-balance-skeleton').count(),0,'The initial fixture balance is ready when the splash ends');


 await page.getByLabel('Language',{exact:true}).selectOption('fa');
 await page.waitForFunction(()=>document.documentElement.dir==='rtl');
 assert.match(await page.locator('h1').innerText(),/[\u0600-\u06ff]/);
 assert.match(await page.locator('.sidebar nav').innerText(),/[\u0600-\u06ff]/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.screenshot({path:'build/walwel-persian-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:'build/walwel-persian-mobile.png',fullPage:true});
 await page.locator('.mw-balance-picker-trigger').click();await page.locator('.mw-wallet-popover').waitFor();await page.screenshot({path:'build/walwel-picker-persian-mobile.png',animations:'disabled'});assert.ok(await page.evaluate(()=>{const r=document.querySelector('.mw-wallet-popover').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}));await page.locator('.mw-wallet-popover-heading .icon-button').click();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.locator('.language-picker select').selectOption('en');
 await page.waitForFunction(()=>document.documentElement.dir==='ltr');
 await page.setViewportSize({width:1440,height:1100});
 await page.getByRole('button',{name:'Manage tokens',exact:true}).waitFor();
 await page.getByRole('button',{name:'Ethereum',exact:true}).click();
 const picker=page.getByRole('button',{name:'Wallet and Child account',exact:true});
 await picker.click();await page.getByRole('combobox',{name:'Search wallets'}).fill('Child 1');
 assert.equal(await page.getByRole('listbox',{name:'Wallet and Child account',exact:true}).getByRole('option').count(),1);
 await page.getByRole('combobox',{name:'Search wallets'}).press('Enter');
 assert.match(await picker.innerText(),/Child 1/);
 await selectBalance('account:child-0-ethereum-mainnet');
 await picker.press('ArrowDown');await page.getByRole('combobox',{name:'Search wallets'}).press('ArrowDown');await page.getByRole('combobox',{name:'Search wallets'}).press('ArrowUp');await page.getByRole('combobox',{name:'Search wallets'}).press('Escape');
 assert.equal(await picker.getAttribute('aria-expanded'),'false');assert.equal(await picker.evaluate(element=>element===document.activeElement),true);
 await picker.click();await page.getByRole('combobox',{name:'Search wallets'}).fill('not-a-wallet-123');await page.getByText('No wallets found.',{exact:true}).waitFor();await page.getByRole('heading',{name:'Welcome back, Omid.'}).click();assert.equal(await picker.getAttribute('aria-expanded'),'false');
 await picker.click();await page.getByRole('combobox',{name:'Search wallets'}).press('Tab');assert.equal(await picker.getAttribute('aria-expanded'),'false');assert.equal(await page.locator('.mw-wallet-popover').count(),0);

 for(const n of walletNetworks){await page.getByRole('button',{name:n.name,exact:true}).click();await page.locator('.mw-network-switch').filter({hasText:n.name}).waitFor();await page.locator('.mw-asset-row').filter({hasText:n.symbol}).first().waitFor();await page.locator('.mw-asset-row').filter({hasText:'USDT'}).click();const image=page.locator('.mw-main-amount .mw-token-mark img');await image.waitFor();assert.equal(await image.getAttribute('src'),tokenIconCatalog[n.id][usdtContracts[n.id]]);await page.waitForFunction(()=>document.querySelector('.mw-main-amount .mw-token-mark img')?.naturalWidth>0);await page.locator('.mw-asset-row').filter({hasText:n.symbol}).first().click();await page.getByRole('button',{name:'My wallets',exact:true}).first().click();assert.match(await page.locator('.mw-wallet-group').first().innerText(),/Child 0[\s\S]*Child 1/);await page.getByRole('button',{name:'Overview',exact:true}).first().click();}
 await page.getByRole('button',{name:'BNB Smart Chain',exact:true}).click();

 const usdtIcon='/networks/tokens/bsc/0x55d398326f99059ff775485246999027b3197955.png';
 await page.locator('.mw-asset-row').filter({hasText:'USDT'}).click();
 const heroIcon=page.locator('.mw-main-amount .mw-token-mark img');
 await heroIcon.waitFor();
 assert.equal(await heroIcon.getAttribute('src'),usdtIcon);
 await page.waitForFunction(()=>document.querySelector('.mw-main-amount .mw-token-mark img')?.naturalWidth>0);
 assert.match(await page.locator('.mw-main-amount').innerText(),/25.5/);
 await page.locator('.mw-asset-row').filter({hasText:'BNB'}).first().click();
 await page.waitForFunction(()=>document.querySelector('.mw-main-amount .mw-token-mark img')?.getAttribute('src')==='/networks/bsc-mainnet.png');
 await page.locator('.mw-asset-row').filter({hasText:'ZERO'}).waitFor();
 await page.getByRole('switch',{name:'Hide zero balances',exact:true}).check();
 await page.waitForFunction(()=>!Array.from(document.querySelectorAll('.mw-asset-row')).some(r=>r.textContent.includes('ZERO')));
 await page.getByRole('button',{name:'Ethereum',exact:true}).click();
 assert.equal(await page.getByRole('switch',{name:'Hide zero balances',exact:true}).isChecked(),false);
 await page.getByRole('button',{name:'BNB Smart Chain',exact:true}).click();
 assert.equal(await page.getByRole('switch',{name:'Hide zero balances',exact:true}).isChecked(),true);
 const readKey='bsc-mainnet:child-0-bsc-mainnet',beforeReads=balanceReads.get(readKey);
 await selectBalance('account:child-1-bsc-mainnet');
 await page.waitForTimeout(100);
 assert.equal(await page.locator('.mw-asset-row').filter({hasText:'ZERO'}).count(),0);
 await page.waitForTimeout(600);
 await page.getByRole('button',{name:'Send',exact:true}).click();
 assert.equal(await page.getByLabel('Recipient address',{exact:true}).getAttribute('readonly'),'');
 assert.equal(await page.getByLabel('Recipient address',{exact:true}).inputValue(),'0x60e03bb594f081bb827b5704d99a6575ecc35430');
 await page.getByText('Child accounts can only send to Child 0 of the same HD wallet.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Close dialog',exact:true}).click();
 await selectBalance('account:child-0-bsc-mainnet');
 await page.waitForTimeout(250);
 assert.equal(balanceReads.get(readKey),beforeReads,'Switching to cached Child must not read its balances again');
 await page.waitForTimeout(11000);
 liveDeposit=true;
 await page.waitForFunction(()=>document.querySelector('.mw-main-amount')?.textContent?.includes('2'),{},{timeout:20000});
 await page.getByRole('button',{name:'Notifications',exact:true}).click();
 await page.locator('.mw-notification-panel').getByText(/0.75 BNB/).waitFor();
 await page.getByRole('button',{name:'Notifications',exact:true}).click();
 await page.getByRole('switch',{name:'Hide zero balances',exact:true}).uncheck();
 await page.locator('.mw-asset-row').filter({hasText:'ZERO'}).waitFor();
 await page.getByRole('button',{name:'Polygon',exact:true}).click();await selectBalance('account:child-0-polygon-mainnet');await page.locator('.mw-asset-row').filter({hasText:'USDT'}).click();await page.waitForTimeout(300);
 await page.screenshot({path:new URL('desktop-light.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true,animations:'disabled'});
 await picker.click();await page.screenshot({path:'build/walwel-picker-desktop-light.png',animations:'disabled'});await page.getByRole('button',{name:'Close wallet selector',exact:true}).click();
 await page.getByLabel('Color theme',{exact:true}).selectOption('dark');await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
 await page.screenshot({path:new URL('desktop-dark.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true,animations:'disabled'});
 await picker.click();await page.screenshot({path:'build/walwel-picker-desktop-dark.png',animations:'disabled'});await page.getByRole('button',{name:'Close wallet selector',exact:true}).click();
 await page.getByRole('button',{name:'Manage tokens',exact:true}).click();await page.getByLabel('Search tokens').fill('USDC');
 await page.getByRole('switch',{name:'Show USDC on Polygon'}).check();await page.getByRole('button',{name:'Close dialog',exact:true}).click();assert.equal(preferences.get('polygon-mainnet:usdc'),true);
 await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address',{exact:true}).fill('0x'+'3'.repeat(40));await page.getByLabel(/^Amount in /).fill('0.000001');await page.getByRole('button',{name:'Review transfer',exact:true}).click();
 await page.getByLabel('Authenticator code',{exact:true}).fill('123456');await page.getByRole('button',{name:'Confirm transfer',exact:true}).click();await page.getByRole('heading',{name:'Authorizing your transfer.'}).waitFor();
 const prepared=writes.find(r=>r.path==='/transfers/prepare');assert.equal(prepared.body.networkId,'polygon-mainnet');assert.equal(prepared.body.assetId,'polygon-mainnet:usdt');assert.equal(prepared.body.amount,'0.000001');
 await page.getByRole('button',{name:'Close dialog',exact:true}).click();await page.getByRole('button',{name:'Receive',exact:true}).click();await page.getByText('Token contract',{exact:false}).waitFor();assert.match(await page.locator('dialog').innerText(),/Polygon/);await page.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(200);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile horizontal overflow');await page.screenshot({path:new URL('mobile-dark.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true,animations:'disabled'});
 await picker.click();await page.screenshot({path:'build/walwel-picker-mobile-dark.png',animations:'disabled'});assert.ok(await page.evaluate(()=>{const r=document.querySelector('.mw-wallet-popover').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}));await page.getByRole('button',{name:'Close wallet selector',exact:true}).click();
 await page.getByLabel('Color theme',{exact:true}).selectOption('light');await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');await page.screenshot({path:new URL('mobile-light.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true,animations:'disabled'});
 assert.deepEqual(errors,[]);assert.equal(writes.filter(r=>r.path.endsWith('/confirm')).length,1);console.log('Walwel browser checks passed: authenticated preload during splash without workspace remount, six network scopes and token logos, Child labels, tokens, exact transfer review, automatic authorization, receive QR, dark/light and mobile. No real request submitted.');
}finally{await browser.close();}
