import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';

const sessionId = '63e42e8b-8b9d-4e99-ae0e-21c6a2ab4317';
const identity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] };
const session = { sessionId, taskId: 'f6db3629-75fb-4274-bac7-79ae5e786393', status: 'SEALED', coverageComplete: true, droppedEvents: 0, lastSequence: 2, lastHeartbeatAt: '2026-12-03T12:00:00.000Z', latestBatchId: 'batch_1_2', latestBatchRoot: 'a'.repeat(64), commitmentState: 'VERIFIED', topicId: '0.0.42', topicSequence: 9, consensusTimestamp: '1764000000.000000001' };

async function fixtures(page: import('@playwright/test').Page, sessions: unknown[]) {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm06-ui-fixture-session', url: 'http://127.0.0.1:3101' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: identity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 1000, reservedCents: 0 } } }));
  await page.route('**/api/evidence', (route) => route.fulfill({ status: 200, json: { sessions } }));
  await page.route(`**/api/evidence/${sessionId}/events`, (route) => route.fulfill({ status: 200, json: { sessionId, events: [
    { sequence: 1, kind: 'process.exec', observedAt: '2026-12-03T12:00:00.000Z', digest: 'b'.repeat(64), previousDigest: '0'.repeat(64), detailStatus: 'verified', action: 'Executed python3', executable: 'python3', processId: 420, outcome: 'success' },
    { sequence: 2, kind: 'file.write', observedAt: '2026-12-03T12:00:01.000Z', digest: 'c'.repeat(64), previousDigest: 'b'.repeat(64), detailStatus: 'verified', action: 'Opened a file for writing', processId: 420, targetFingerprint: 'd'.repeat(64) },
  ], cursor: 2 } }));
}

test('M06 Evidence Vault distinguishes empty state and renders verified session metadata without private source', async ({ page }) => {
  await fixtures(page, []);
  await page.goto('/evidence');
  await expect(page.getByRole('link', { name: 'Evidence Vault' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Evidence Vault' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No recorder evidence yet' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);

  await fixtures(page, [session]);
  await page.goto('/evidence');
  await expect(page.getByText('Commitment verified')).toBeVisible();
  await expect(page.getByText('0.0.42 · 9')).toBeVisible();
  await page.getByRole('button', { name: 'View events' }).click();
  await expect(page.getByRole('heading', { name: 'Observed agent activity' })).toBeVisible();
  await expect(page.getByText('Executed python3')).toBeVisible();
  await expect(page.getByText('Opened a file for writing')).toBeVisible();
  await expect(page.getByText(/Executable: python3.*process.*420/)).toBeVisible();
  await expect(page.getByText('Target fingerprint: dddddddd…dddddd')).toBeVisible();
  await expect(page.getByText('process.exec')).toBeVisible();
  await expect(page.getByText(/Paths, source text, and command arguments stay private/)).toBeVisible();
  await expect(page.getByText(/customer-secret|private-project/)).toHaveCount(0);

  const evidenceDir = resolve(process.cwd(), '../../.agentseal/evidence/M06/ui');
  await mkdir(evidenceDir, { recursive: true });
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise<void>((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))));
    if (width <= 767) await expect.poll(() => page.locator('aside.sidebar').evaluate((element) => element.getBoundingClientRect().right), { timeout: 1000 }).toBeLessThanOrEqual(0);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      scrollX: window.scrollX,
      mainLeft: document.querySelector('main.main-content')?.getBoundingClientRect().left ?? -1,
      sidebarRight: document.querySelector('aside.sidebar')?.getBoundingClientRect().right ?? -1,
      mobileMenuVisible: getComputedStyle(document.querySelector('button.mobile-menu')!).display !== 'none',
    }));
    expect(layout.overflow, `page overflowed at ${width}px`).toBe(false);
    expect(layout.scrollX, `page should start at horizontal scroll zero at ${width}px`).toBe(0);
    if (width <= 767) {
      expect(layout.mainLeft, `main content should start at x=0 at ${width}px`).toBe(0);
      expect(layout.sidebarRight, `mobile drawer should be closed at ${width}px`).toBeLessThanOrEqual(0);
      expect(layout.mobileMenuVisible, `mobile navigation button should be visible at ${width}px`).toBe(true);
    }
    await page.screenshot({ path: resolve(evidenceDir, `evidence-${width}.png`) });
  }
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations.filter((item) => item.impact === 'critical' || item.impact === 'serious')).toEqual([]);
});
