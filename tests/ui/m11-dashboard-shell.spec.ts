import { expect, test } from '@playwright/test';

const identity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] };
const wallet = { currency: 'USD', unit: 'cents', dataSource: 'fixture', depositedCents: 1000, consumedCents: 155, lifetimeConsumedCents: 155, reservedCents: 0, customerLiabilityCents: 845, earnedRevenueCents: 155, availableCents: 845, lowBalanceThresholdCents: 100, dailyLimitCents: 2000, estimate: { maxActiveMinutes: 75, monitorReservedCents: 25, auditReservedCents: 8, shutdownReservedCents: 2, reservedCents: 35, activeRateCentsPerHour: 20, auditAndShutdownCents: 10 }, receipts: [] };
const dashboardRoutes = [
  { path: '/overview', title: 'Overview' },
  { path: '/projects', title: 'Projects' },
  { path: '/projects/1f0f330b-37c4-42f3-9f20-4a7fe9698892/workspace', title: 'Coding Workspace' },
  { path: '/observers', title: 'Observer directory' },
  { path: '/audits', title: 'Audit Center' },
  { path: '/approvals', title: 'Approvals' },
  { path: '/evidence', title: 'Evidence Vault' },
  { path: '/wallet', title: 'Wallet & Usage' },
  { path: '/admin/economics', title: 'Operating Economics' },
  { path: '/admin/treasury', title: 'Conversion history' },
];

test('M11 dashboard shell shows the brand logo and the correct current breadcrumb on every dashboard route', async ({ page }) => {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm11-shell-session', url: 'http://127.0.0.1:3100' }]);
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: identity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet } }));

  for (const route of dashboardRoutes) {
    await page.goto(route.path);
    const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(breadcrumb.locator('[aria-current="page"]'), route.path).toHaveText(route.title);
    const brandLogo = page.getByRole('link', { name: 'AgentSeal overview' }).locator('img');
    await expect(brandLogo).toBeVisible();
    await expect.poll(() => brandLogo.evaluate((image: HTMLImageElement) => image.naturalWidth), { message: `${route.path} brand asset failed to load` }).toBeGreaterThan(0);
  }
});
