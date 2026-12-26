// Isolated browser fixtures only. No Mainnet credentials or transactions.
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { networkCatalog } from '../../../src/core/networks/catalog.js';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const origin = 'http://127.0.0.1:3103';
await mkdir(new URL('../test-artifacts/', import.meta.url), { recursive: true });
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    const session = { user: { id: 'fixture-user', email: 'fixture@example.com', name: 'Alex Morgan', status: 'active', mfaEnabled: true }, csrf: 'fixture-csrf' };
    let signedIn = false;
    let writes = 0;
    const address = 'E65AeeGhoAuyPnSD1Sz5tjWT89XKTm48EH7LRbo1kSv6';
    await context.route('**/api/walwel/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === 'POST') writes++;
        let result = {};
        if (path.endsWith('/auth/session'))
            result = signedIn ? session : { user: null, signupEnabled: true };
        else if (path.endsWith('/networks'))
            result = networkCatalog('devnet');
        else if (path.endsWith('/wallets'))
            result = { roots: [{ id: 'root-1', label: 'Everyday wallet', state: 'active' },{id:'root-2',label:'Savings',state:'active'}], accounts: [
                { id: 'account-2', rootId: 'root-1', label: 'Everyday wallet', chain: 'solana', network: 'devnet', address:'6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot', index: 1, kind: 'hd_child', balanceLamports: '2000000', error: null },
                { id: 'account-1', rootId: 'root-1', label: 'Everyday wallet', chain: 'solana', network: 'devnet', address, index: 0, kind: 'hd_child', balanceLamports: '16572750', error: null },
                { id: 'account-3', rootId: 'root-2', label: 'Savings', chain: 'solana', network: 'devnet', address:'E4j4DE1jD1yUrv4fMspBoB2vzVKJs91VZiXya9idaNsr', index: 0, kind: 'hd_child', balanceLamports: '3000000', error: null }
            ], executionEnabled: true };
        else if (path.endsWith('/actions') || path.endsWith('/activity'))
            result = { items: [] };
        else if (path.endsWith('/transfers/prepare'))
            result = { id: 'fixture-transfer', estimate: { from: address, to: '6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot', amountSol: '0.0001', estimatedFeeSol: '0.000005', totalRequiredSol: '0.000105' } };
        else if (path.endsWith('/confirm'))
            result = { id: 'fixture-transfer', state: 'under_review' };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
    });
    await page.emulateMedia({ colorScheme: 'light' });
    const response = await page.goto(origin);
    await page.getByRole('heading', { name: 'Welcome back.' }).waitFor();
    assert.match(response.headers()['content-security-policy'], /nonce-/);
    assert.doesNotMatch(response.headers()['content-security-policy'], /script-src[^;]*unsafe-inline/);
    const theme = page.getByLabel('Color theme', { exact: true });
    const appearance = async (value) => {
        await page.waitForFunction(value => document.documentElement.dataset.theme === value, value);
    };
    const contrast = async () => {
        const ratios = await page.evaluate(() => {
            const luminance = color => {
                const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => {
                    v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
                });
                return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
            };
            return [...document.querySelectorAll('.muted,.small-note,.field>span,.account-name small,.theme-picker select')]
                .filter(el => el.getClientRects().length)
                .map(el => {
                    let parent = el;
                    while (parent && getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
                    if (!parent || getComputedStyle(parent).backgroundImage !== 'none') return 99;
                    const a = luminance(getComputedStyle(el).color), b = luminance(getComputedStyle(parent).backgroundColor);
                    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
                });
        });
        assert.ok(ratios.every(value => value >= 4.5), `Text contrast: ${ratios.join(', ')}`);
    };
    await appearance('light');
    await theme.selectOption('dark');
    await appearance('dark');
    await contrast();
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(48, 50, 56)');
    await page.screenshot({ path: new URL('../test-artifacts/login-dark-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.reload();
    await page.getByRole('heading', { name: 'Welcome back.' }).waitFor();
    await appearance('dark');
    assert.equal(await theme.inputValue(), 'dark');
    await theme.selectOption('light');
    await appearance('light');
    await contrast();
    await page.screenshot({ path: new URL('../test-artifacts/login-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    signedIn = true;
    await page.reload();
    await page.getByRole('heading', { name: 'Good to see you, Alex.' }).waitFor();
    await page.locator('.balance-amount').filter({ hasText: '0.02157275' }).waitFor();
    const writesBeforeSelection = writes;
    await page.getByLabel('Wallet network', { exact: true }).selectOption('bsc-mainnet');
    await page.getByRole('heading', { name: 'BNB Smart Chain', exact: true }).waitFor();
    assert.equal(await page.locator('.balance-amount').count(), 0, 'No Solana balance under BSC');
    assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).count(), 0);
    await page.screenshot({ path: new URL('../test-artifacts/network-unavailable.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.getByRole('button', { name: 'Back to your active network' }).click();
    await page.locator('.balance-amount').filter({ hasText: '0.02157275' }).waitFor();
    assert.equal(writes, writesBeforeSelection, 'Network selection must not submit a setup or payment');
    await theme.selectOption('dark');
    await appearance('dark');
    await contrast();
    const other = await context.newPage();
    other.on('pageerror', e => errors.push(e.message));
    await other.goto(origin);
    await other.getByRole('heading', { name: 'Good to see you, Alex.' }).waitFor().catch(async error => {
        console.error('Second tab:', await other.locator('body').innerText(), errors);
        throw error;
    });
    await other.getByLabel('Color theme').selectOption('light');
    await appearance('light');
    await other.close();
    await theme.selectOption('system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await appearance('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await appearance('light');
    await theme.selectOption('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await appearance('dark');
    await page.getByLabel('Display balance').selectOption('root:root-1');
    await page.locator('.balance-amount').filter({hasText:'0.01857275'}).waitFor();
    await page.getByLabel('Display balance').selectOption('account:account-2');
    await page.locator('.balance-amount').filter({hasText:'0.002'}).waitFor();
    await page.getByRole('button',{name:'Refresh wallet balances',exact:true}).click();
    await page.locator('.balance-amount').filter({hasText:'0.002'}).waitFor();
    await page.getByLabel('Display balance').selectOption('account:account-3');
    await page.locator('.balance-amount').filter({hasText:'0.003'}).waitFor();
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'My wallets',exact:true}).click();
    const children=await page.locator('.wallet-group').first().locator('.wallet-account>div>strong').allTextContents();
    assert.deepEqual(children,['Child 0 ','Child 1 ']);
    await page.getByRole('button',{name:'Show balance for Everyday wallet Child 1',exact:true}).click();
    await page.locator('.balance-amount').filter({hasText:'0.002'}).waitFor();
    await page.getByLabel('Display balance').selectOption('account:account-1');
    await page.screenshot({ path: new URL('../test-artifacts/wallet-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.getByRole('button', { name: 'Receive', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    await contrast();
    assert.equal(await page.locator('.qr-box').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    assert.match(await page.getByRole('dialog').innerText(),/Child 0/);
    assert.equal(await page.locator('dialog svg').count() > 0, true);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByLabel('Recipient Solana address').fill('6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot');
    await page.getByLabel('Amount in SOL').fill('0.0001');
    await page.getByRole('button', { name: 'Review transfer' }).click();
    await page.getByRole('button', { name: 'Confirm & send' }).waitFor();
    await page.getByLabel('Authenticator code').fill('123456');
    await page.getByRole('button', { name: 'Confirm & send' }).click();
    await page.getByRole('heading', { name: 'We’re checking this transfer.' }).waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole('heading', { name: 'Good to see you, Alex.' }).waitFor();
    await page.getByLabel('Display balance').selectOption('account:account-1');
    await page.locator('.balance-amount').filter({ hasText: '0.01657275' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'Mobile horizontal overflow');
    await page.screenshot({ path: new URL('../test-artifacts/wallet-mobile.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Wallets' }).click();
    await page.getByRole('heading', { name: 'A home for every wallet.' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await contrast();
    assert.equal(await page.locator('.wallet-group').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(39, 41, 46)');
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Security' }).click();
    await contrast();
    await theme.selectOption('light');
    await appearance('light');
    await contrast();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.screenshot({ path: new URL('../test-artifacts/security-light-mobile.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS: light/dark/system appearance, saved preference, cross-tab sync, text contrast, mobile layouts, Child labels/balances, CSP hydration, receive dialog, transfer review/status. Fixtures only; no funds sent.');
}
finally {
    await browser.close();
}
