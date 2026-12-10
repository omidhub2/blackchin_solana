// Isolated browser fixtures only. No Mainnet credentials or transactions.
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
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
    const address = 'E65AeeGhoAuyPnSD1Sz5tjWT89XKTm48EH7LRbo1kSv6';
    await page.route('**/api/walwel/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        let result = {};
        if (path.endsWith('/auth/session'))
            result = signedIn ? session : { user: null, signupEnabled: true };
        else if (path.endsWith('/wallets'))
            result = { roots: [{ id: 'root-1', label: 'Everyday wallet', state: 'active' }], accounts: [{ id: 'account-1', rootId: 'root-1', label: 'Everyday wallet', chain: 'solana', network: 'devnet', address, index: 0, kind: 'hd_child', balanceLamports: '16572750', error: null }], executionEnabled: true };
        else if (path.endsWith('/actions') || path.endsWith('/activity'))
            result = { items: [] };
        else if (path.endsWith('/transfers/prepare'))
            result = { id: 'fixture-transfer', estimate: { from: address, to: '6N3sh6C7Pn1fojxzwfCR9n8woecQ1rYUvSNA9LJ2wnot', amountSol: '0.0001', estimatedFeeSol: '0.000005', totalRequiredSol: '0.000105' } };
        else if (path.endsWith('/confirm'))
            result = { id: 'fixture-transfer', state: 'under_review' };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
    });
    const response = await page.goto(origin);
    await page.getByRole('heading', { name: 'Welcome back.' }).waitFor();
    assert.match(response.headers()['content-security-policy'], /nonce-/);
    assert.doesNotMatch(response.headers()['content-security-policy'], /script-src[^;]*unsafe-inline/);
    await page.screenshot({ path: new URL('../test-artifacts/login-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    signedIn = true;
    await page.reload();
    await page.getByRole('heading', { name: 'Good to see you, Alex.' }).waitFor();
    await page.locator('.balance-amount').filter({ hasText: '0.01657275' }).waitFor();
    await page.screenshot({ path: new URL('../test-artifacts/wallet-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.getByRole('button', { name: 'Receive', exact: true }).click();
    await page.getByRole('dialog').waitFor();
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
    await page.locator('.balance-amount').filter({ hasText: '0.01657275' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'Mobile horizontal overflow');
    await page.screenshot({ path: new URL('../test-artifacts/wallet-mobile.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Wallets' }).click();
    await page.getByRole('heading', { name: 'A home for every wallet.' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS: desktop/mobile layouts, CSP hydration, receive dialog, transfer review/status, mobile navigation. Fixtures only; no funds sent.');
}
finally {
    await browser.close();
}
