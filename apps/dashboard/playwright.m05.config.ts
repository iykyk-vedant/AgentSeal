import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../../tests/ui',
  testMatch: 'm05-workspace.spec.ts',
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:3101', screenshot: 'only-on-failure' },
  webServer: {
    command: 'pnpm --filter @agentseal/dashboard exec next dev -p 3101',
    url: 'http://127.0.0.1:3101',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { AGENTSEAL_NEXT_DIST_DIR: '.next-m05' },
  },
});
