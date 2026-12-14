// Local browser fixtures only. No live credentials, database or chain requests.
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { networkCatalog } from '../../../src/core/networks/catalog.js';
import { defaultNetworkProfile } from '../../../src/core/networks/profile.js';

const origin = process.env.CORE_UI_TEST_URL || 'http://127.0.0.1:3105';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local fixture server required');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [], writes = [], drafts = new Map();
let second = true;
await mkdir(new URL('../test-artifacts/', import.meta.url), { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/api/v1/dashboard/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1/dashboard', '');
    let result = {};
    if (path === '/stream') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (path === '/auth/session') result = { user: { id: 'fixture', email: 'fixture@example.com', displayName: 'Fixture Admin', role: second ? 'admin' : 'viewer', status: 'active' }, canSecondApprove: second, csrfToken: 'fixture' };
    else if (path === '/networks') result = { ...networkCatalog('mainnet-beta'), profileDraftsEnabled: true };
    else if (/^\/networks\/[^/]+\/profile$/.test(path)) {
      const id = path.split('/')[2];
      let saved = drafts.get(id) ?? { version: 0, profile: defaultNetworkProfile(id) };
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON();
        assert.equal(body.expectedVersion, saved.version);
        assert.notEqual(id, 'solana-mainnet');
        writes.push({ id, body });
        saved = { version: saved.version + 1, profile: body.profile };
        drafts.set(id, saved);
      }
      result = { ...saved, networkId: id, editable: id !== 'solana-mainnet', draftOnly: true, affectsRuntime: false };
    } else if (path === '/network') result = { network: 'mainnet-beta', commitment: 'confirmed', rpc: { status: 'ok', latencyMs: 12 }, scanner: { cursors: [], lastRunAt: null }, supportedAssets: ['SOL'], unsupported: ['EVM', 'TRON'] };
    else if (path === '/notifications') result = { counts: {}, items: [], watermark: null };
    else if (path.endsWith('/notifications')) result = { count: 0, items: [], canApprove: second };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(result) });
  });
  await page.goto(origin + '/network');
  const select = page.getByLabel('Selected network', { exact: true });
  await page.getByText('No scanner cursors recorded.', { exact: true }).waitFor();
  assert.equal(await select.inputValue(), 'solana-mainnet');
  assert.equal(await page.getByRole('button', { name: 'Save configuration draft' }).count(), 0);
  await select.selectOption('bsc-mainnet');
  await page.getByRole('heading', { name: 'BNB Smart Chain runtime is not installed' }).waitFor();
  assert.equal(await page.getByText('No scanner cursors recorded.', { exact: true }).count(), 0);
  await page.getByLabel('Primary RPC secret reference', { exact: true }).fill('secret:bsc/mainnet/primary');
  await page.getByLabel('Gas limit ceiling', { exact: true }).fill('100000');
  await page.getByRole('button', { name: 'Save configuration draft' }).click();
  await page.getByText('Version 1', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, 'bsc-mainnet');
  await page.screenshot({ path: new URL('../test-artifacts/network-bsc-desktop.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
  await select.selectOption('tron-mainnet');
  await page.getByLabel('Energy limit', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Primary RPC secret reference', { exact: true }).inputValue(), '');
  assert.equal(await page.getByLabel('Gas limit ceiling', { exact: true }).count(), 0);
  await select.selectOption('bsc-mainnet');
  await page.getByLabel('Gas limit ceiling', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Primary RPC secret reference', { exact: true }).inputValue(), 'secret:bsc/mainnet/primary');
  await page.setViewportSize({ width: 390, height: 844 });
  await select.selectOption('dogecoin-mainnet');
  await page.getByLabel('Fee rate ceiling', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: new URL('../test-artifacts/network-doge-mobile.png', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), fullPage: true });
  second = false;
  await page.reload();
  await select.selectOption('bsc-mainnet');
  await page.getByText('Only the designated second administrator can edit network drafts.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save configuration draft' }).count(), 0);
  assert.equal(await page.getByLabel('Primary RPC secret reference', { exact: true }).isDisabled(), true);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
  await context.close();
  console.log('PASS: independent BSC/TRON/DOGE drafts, protected live Solana, second-admin editor, exact network/version save, desktop/mobile. Fixtures only.');
} finally { await browser.close(); }
