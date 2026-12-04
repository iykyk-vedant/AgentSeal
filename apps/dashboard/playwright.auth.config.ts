import { defineConfig } from '@playwright/test';

process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';

export default defineConfig({
  testDir: '../../tests/ui-auth',
  testMatch: '**/*.spec.ts',
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:3104', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'pnpm --filter @agentseal/api dev', url: 'http://127.0.0.1:3103/health', reuseExistingServer: false, timeout: 120_000, env: { HOST: '127.0.0.1', PORT: '3103', DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test', DATABASE_HOSTADDR: '' } },
    { command: 'pnpm dev --hostname 127.0.0.1 --port 3104', url: 'http://127.0.0.1:3104', reuseExistingServer: false, timeout: 120_000, env: { AGENTSEAL_NEXT_DIST_DIR: '.next-e2e-auth', AGENTSEAL_API_ORIGIN: 'http://127.0.0.1:3103' } },
  ],
});
