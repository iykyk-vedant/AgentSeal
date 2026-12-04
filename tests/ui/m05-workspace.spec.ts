import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';

const projectId = '2fbbcc24-9a74-4de3-8587-5ca0245a5120';
const identity = {
  userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57',
  tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20',
  roles: ['owner'],
};

async function setWorkspaceFixtures(page: import('@playwright/test').Page, project: Record<string, unknown>, runner: Record<string, unknown>, availableCents = 1000) {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm05-fixture-session', url: 'http://127.0.0.1:3001' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: identity }));
  await page.route(`**/api/projects/${projectId}`, (route) => route.fulfill({ status: 200, json: { project } }));
  await page.route('**/api/runner/status', (route) => route.fulfill({ status: 200, json: runner }));
  await page.route('**/api/wallet', (route) => route.fulfill({
    status: 200,
    json: { wallet: { currency: 'USD', unit: 'cents', dataSource: 'fixture', availableCents, reservedCents: 0 } },
  }));
}

test('M05-T07 task submission stays disabled without an approved project snapshot', async ({ page }) => {
  await setWorkspaceFixtures(page, {
    id: projectId,
    name: 'M05 synthetic fixture',
    latest_snapshot_id: null,
    latest_snapshot_digest: null,
  }, { available: true, recorderReady: false });

  const response = await page.goto(`/projects/${projectId}/workspace`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Coding Workspace' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run task' })).toBeDisabled();
  await expect(page.getByText('Upload a project snapshot to enable task execution.')).toBeVisible();
});

test('M05-T07 task submission stays disabled when the wallet is empty', async ({ page }) => {
  await setWorkspaceFixtures(page, {
    id: projectId,
    name: 'M05 synthetic fixture',
    latest_snapshot_id: '0c317021-5d4b-4de3-8587-5ca0245a5120',
    latest_snapshot_digest: 'a'.repeat(64),
  }, { available: true, recorderReady: false }, 0);
  await page.goto(`/projects/${projectId}/workspace`);
  await expect(page.getByRole('button', { name: 'Run task' })).toBeDisabled();
  await expect(page.getByText('Add credits before running a task.')).toBeVisible();
});

test('M05-T07 task submission stays disabled when no runner is available', async ({ page }) => {
  await setWorkspaceFixtures(page, {
    id: projectId,
    name: 'M05 synthetic fixture',
    latest_snapshot_id: '0c317021-5d4b-4de8-8402-b17cfec2f180',
    latest_snapshot_digest: 'a'.repeat(64),
  }, { available: false, recorderReady: false, reason: 'The isolated task runner is offline.' });

  const response = await page.goto(`/projects/${projectId}/workspace`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Run task' })).toBeDisabled();
  await expect(page.getByText('The isolated task runner is offline.')).toBeVisible();
});

test('M05 workspace stays usable without horizontal overflow at six required viewports', async ({ page }) => {
  await setWorkspaceFixtures(page, {
    id: projectId,
    name: 'M05 synthetic fixture',
    latest_snapshot_id: '0c317021-5d4b-4de3-8587-b17cfec2f180',
    latest_snapshot_digest: 'a'.repeat(64),
  }, { available: true, recorderReady: false, agent: { name: 'OpenCode', version: '2.4.3' } });
  const response = await page.goto(`/projects/${projectId}/workspace`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Coding Workspace' })).toBeVisible();
  await expect(page.getByText('OpenCode 2.4.3', { exact: false })).toBeVisible();
  const evidenceDir = resolve(process.cwd(), '../../.agentseal/evidence/M05/ui');
  await mkdir(evidenceDir, { recursive: true });
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/projects/${projectId}/workspace`);
    await expect(page.getByRole('heading', { name: 'Coding Workspace' })).toBeVisible();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const viewportState = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > window.innerWidth, scrollX: window.scrollX,
      mainLeft: document.querySelector('main.main-content')?.getBoundingClientRect().left ?? -1,
      sidebarRight: document.querySelector('aside.sidebar')?.getBoundingClientRect().right ?? -1,
    }));
    expect(viewportState.overflow, `horizontal overflow at ${width}px`).toBe(false);
    expect(viewportState.scrollX, `workspace should start at the left edge at ${width}px`).toBe(0);
    if (width <= 767) {
      await expect.poll(() => page.locator('aside.sidebar').evaluate((element) => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
      const settledMainLeft = await page.locator('main.main-content').evaluate((element) => element.getBoundingClientRect().left);
      expect(settledMainLeft, `mobile main content should begin at the viewport edge at ${width}px`).toBe(0);
    }
    await page.screenshot({ path: resolve(evidenceDir, `workspace-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations.filter((item) => item.impact === 'critical' || item.impact === 'serious')).toEqual([]);
});
