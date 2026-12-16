import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['evm-presentation.spec.ts', 'evm-chain.spec.ts', 'evm-tokens.spec.ts'],
  outputDir: './test-artifacts/evm-ui',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:3214',
    headless: true,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chromium',
  },
  webServer: {
    command: 'npm run dev -- --webpack --hostname 127.0.0.1 --port 3214',
    url: 'http://127.0.0.1:3214/login',
    reuseExistingServer: true,
    timeout: 120000,
  },
});
