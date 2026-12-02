process.env.API_ACCESS_KEY = process.env.API_ACCESS_KEY || 'k'.repeat(40);

import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';

import { buildServer } from '../src/api/server.js';
import { AppError } from '../src/core/errors.js';
import { createMetricsService } from '../src/core/metrics.service.js';

const API_KEY = process.env.API_ACCESS_KEY;
const DESTINATION = Keypair.generate().publicKey.toBase58();

/**
 * Minimal fake service container that records calls, so route contracts
 * (validation, status codes, auth, error mapping) are tested without a DB.
 */
function createFakeServices() {
  const calls = [];
  const record = (name) => (...args) => {
    calls.push([name, ...args]);
    return null;
  };

  const state = {
    hdWallet: {
      id: '1',
      ownerId: null,
      label: null,
      network: 'devnet',
      derivationScheme: 'bip39+slip10-ed25519/v1',
      derivationPathTemplate: "m/44'/501'/{accountIndex}'/0'",
      nextAccountIndex: 3,
      status: 'active',
      phraseProvisioned: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    account: {
      id: '10',
      hdWalletId: '1',
      publicKey: DESTINATION,
      accountIndex: 0,
      derivationPath: "m/44'/501'/0'/0'",
      walletType: 'hd_child',
      network: 'devnet',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  };

  return {
    calls,
    state,
    services: {
      hdWallets: {
        async createHdWallet(input) {
          calls.push(['createHdWallet', input]);
          return {
            wallet: state.hdWallet,
            recovery: { token: 't'.repeat(64), wordCount: 24, expiresAt: 'x', warning: 'w' }
          };
        },
        async getHdWallet(id) {
          calls.push(['getHdWallet', id]);
          if (String(id) !== state.hdWallet.id) throw new AppError('HD wallet was not found', 404, 'HD_WALLET_NOT_FOUND');
          return state.hdWallet;
        },
        async updateStatus(id, status) {
          calls.push(['updateStatus', id, status]);
          return { ...state.hdWallet, status };
        },
        async consumeRecoveryPhrase(input) {
          calls.push(['consumeRecoveryPhrase', input]);
          if (!input.confirm) throw new AppError('confirm required', 409, 'CONFIRMATION_REQUIRED');
          return { hdWalletId: String(input.hdWalletId), mnemonic: 'a b c', wordCount: 24, warning: 'w' };
        },
        async revealMnemonicForSigning(id) {
          calls.push(['revealMnemonicForSigning', id]);
          return 'abandon '.repeat(23) + 'diesel';
        },
        async deriveAccountPreview(id, index) {
          calls.push(['deriveAccountPreview', id, index]);
          return { hdWalletId: String(id), accountIndex: index, derivationPath: `m/44'/501'/${index}'/0'`, publicKey: 'abc' };
        }
      },
      childWallets: {
        async createAccounts(id, options) {
          calls.push(['createAccounts', id, options.count]);
          await options.resolveMnemonic();
          return { hdWalletId: String(id), accounts: [state.account], nextAccountIndex: 4 };
        },
        async listAccounts(id, paging) {
          calls.push(['listAccounts', id, paging.limit, paging.offset]);
          return { hdWalletId: String(id), total: 1, limit: 100, offset: 0, items: [state.account] };
        },
        async getAccountAtIndex(id, index) {
          calls.push(['getAccountAtIndex', id, index]);
          return { ...state.account, accountIndex: index };
        },
        async getAccountByPublicKey(publicKey) {
          calls.push(['getAccountByPublicKey', publicKey]);
          return publicKey === DESTINATION ? state.account : null;
        },
        async setAccountStatus(publicKey, status) {
          calls.push(['setAccountStatus', publicKey, status]);
          return { ...state.account, status };
        }
      },
      balances: {
        async getWalletBalance(publicKey) {
          calls.push(['getWalletBalance', publicKey]);
          return { publicKey, lamports: '1', sol: '0.000000001' };
        },
        async getHdWalletBalance(id) {
          calls.push(['getHdWalletBalance', id]);
          return { hdWalletId: String(id), totalLamports: '1', totalSol: '0.000000001', accounts: [] };
        }
      },
      deposits: {
        async getDepositAddress(publicKey) {
          calls.push(['getDepositAddress', publicKey]);
          return { publicKey, depositAddress: publicKey, network: 'devnet' };
        },
        async verifyIncoming(signature, publicKey) {
          calls.push(['verifyIncoming', signature, publicKey]);
          return { found: true, signature, publicKey, transfers: [] };
        },
        async recordDeposit(signature, publicKey) {
          calls.push(['recordDeposit', signature, publicKey]);
          return { created: true, deposit: { signature, walletPublicKey: publicKey, status: 'confirmed' } };
        },
        async refreshDeposit(signature, publicKey) {
          calls.push(['refreshDeposit', signature, publicKey]);
          return { signature, walletPublicKey: publicKey, status: 'confirmed' };
        }
      },
      withdrawals: {
        async estimate(input) {
          calls.push(['estimate', input]);
          return { amountLamports: '1', estimatedFeeLamports: '1' };
        },
        async submit(input) {
          calls.push(['submit', input]);
          return { sent: true, signature: '5'.repeat(88), replayed: input.idempotencyKey === 'replay-key-0000001' };
        }
      },
      transactions: {
        async listWalletTransactions(publicKey, query) {
          calls.push(['listWalletTransactions', publicKey, query]);
          return { walletPublicKey: publicKey, items: [] };
        },
        async listHdWalletTransactions(id, query) {
          calls.push(['listHdWalletTransactions', id, query]);
          return { hdWalletId: String(id), items: [] };
        }
      },
      standaloneWallets: {
        async createWallet() {
          calls.push(['createWallet']);
          return { id: '1', publicKey: DESTINATION };
        },
        async getWallet(publicKey) {
          calls.push(['getWallet', publicKey]);
          return null;
        }
      },
      record
    }
  };
}

function makeApp() {
  const fake = createFakeServices();
  const app = buildServer({ logger: false, services: fake.services });
  return { app, fake };
}

const HI = { 'x-api-key': API_KEY };

test('Prometheus metrics are API-key protected and use route templates', async () => {
  const fake = createFakeServices();
  const metrics = createMetricsService();
  const app = buildServer({ logger: false, services: fake.services, metrics });
  try {
    await app.inject({ url: '/health' });
    assert.equal((await app.inject({ url: '/metrics' })).statusCode, 401);
    const response = await app.inject({ url: '/metrics', headers: HI });
    assert.equal(response.statusCode, 200);
    assert.match(response.headers['content-type'], /text\/plain/);
    assert.match(response.body, /blackchin_http_requests_total/);
    assert.equal(response.body.includes('route="/health"'), true);
    assert.equal(response.body.includes('route="/metrics"'), false);
  } finally {
    await app.close();
  }
});

test('health is public; protected operational endpoints require the API key', async () => {
  const { app } = makeApp();

  try {
    assert.equal((await app.inject({ url: '/health' })).statusCode, 200);
    assert.equal((await app.inject({ url: '/metrics' })).statusCode, 401);
    assert.equal((await app.inject({ url: '/metrics', headers: { 'x-api-key': 'wrong' } })).statusCode, 401);
    assert.equal((await app.inject({ url: '/metrics', headers: HI })).statusCode, 503);
  } finally {
    await app.close();
  }
});

test('unknown routes return 404 and invalid JSON returns 400', async () => {
  const { app } = makeApp();

  try {
    const notFound = await app.inject({ url: '/api/v1/nope', headers: HI });
    assert.equal(notFound.statusCode, 404);
    assert.equal(notFound.json().error, 'NOT_FOUND');

    const badJson = await app.inject({
      method: 'POST',
      url: '/api/v1/hd-wallets',
      headers: { ...HI, 'content-type': 'application/json' },
      payload: '{'
    });

    assert.equal(badJson.statusCode, 400);
  } finally {
    await app.close();
  }
});

test('legacy global wallet, HD-wallet and transfer APIs are not mounted', async () => {
  const { app } = makeApp();
  const paths = [
    '/api/v1/wallets',
    `/api/v1/wallets/${DESTINATION}`,
    '/api/v1/hd-wallets',
    '/api/v1/hd-wallets/1/accounts',
    '/api/v1/transfers',
    '/api/v1/transfers/estimate',
    `/api/v1/transfers/${'2'.repeat(88)}`
  ];
  try {
    for (const url of paths) {
      const response = await app.inject({ url, headers: HI });
      assert.equal(response.statusCode, 404, url);
      assert.equal(response.json().error, 'NOT_FOUND', url);
    }
  } finally {
    await app.close();
  }
});

test('authorized metrics scrapes refresh dependency readiness before rendering gauges', async () => {
  let checked = 0;
  const app = buildServer({ logger: { level: 'silent' },
    health: { async ready() { checked++; return {statusCode:503,body:{ready:false}}; } },
    metrics: { recordHttpRequest() {}, render() { return `blackchin_test_probe_count ${checked}\n`; } }
  });
  try {
    assert.equal((await app.inject({method:'GET',url:'/metrics'})).statusCode,401);
    assert.equal(checked,0);
    const result=await app.inject({method:'GET',url:'/metrics',headers:{'x-api-key':process.env.API_ACCESS_KEY}});
    assert.equal(result.statusCode,200);
    assert.match(result.body,/blackchin_test_probe_count 1/);
  } finally { await app.close(); }
});
