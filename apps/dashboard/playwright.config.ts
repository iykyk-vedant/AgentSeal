import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../../tests/ui',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:3105', screenshot: 'only-on-failure' },
  webServer: {
    command: 'pnpm dev --hostname 127.0.0.1 --port 3105',
    url: 'http://127.0.0.1:3105',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { AGENTSEAL_NEXT_DIST_DIR: '.next-e2e' },
  },
});
