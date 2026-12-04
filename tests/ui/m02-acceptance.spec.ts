import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const identity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] };

async function signedIn(page: import('@playwright/test').Page, withEmptyProjectFixture = false) {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'test-session', url: 'http://127.0.0.1:3100' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(identity) }));
  await page.route('**/api/overview', (route) => route.fulfill(withEmptyProjectFixture
    ? { status: 200, contentType: 'application/json', body: JSON.stringify({ projects: [] }) }
    : { status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) }));
}

test('M02-T01 unauthenticated overview redirects to sign-in without exposing workspace data', async ({ page }) => {
  await page.goto('/overview');
  await expect(page).toHaveURL(/\/sign-in(?:\?.*)?$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('M02-T02 workspace dialog traps keyboard focus and restores it to the trigger', async ({ page }) => {
  await signedIn(page);
  await page.goto('/overview');
  const trigger = page.getByRole('button', { name: 'Workspace access' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Workspace access' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
});

test('M02-T03 320px shell has no page-level horizontal overflow', async ({ page }) => {
  await signedIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(widths.scroll, `document scroll width ${widths.scroll} exceeded ${widths.client}`).toBeLessThanOrEqual(widths.client);
});

test('M02-T04 shell matches six contracted viewports and saves screenshots', async ({ page }, testInfo) => {
  await signedIn(page, true);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768], [768, 1024], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    if (width < 768) await expect.poll(() => page.locator('.sidebar').evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    const sizes = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>('.sidebar')!;
      const content = document.querySelector<HTMLElement>('.content-frame')!;
      const header = document.querySelector<HTMLElement>('.topbar')!;
      return { client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, sidebarWidth: sidebar.getBoundingClientRect().width, sidebarRight: sidebar.getBoundingClientRect().right, sidebarClass: sidebar.className, sidebarTransform: getComputedStyle(sidebar).transform, contentOffset: Number.parseFloat(getComputedStyle(content).marginLeft), headerHeight: header.getBoundingClientRect().height };
    });
    expect(sizes.scroll, `overflow at ${width}px`).toBeLessThanOrEqual(sizes.client);
    if (width >= 1280) { expect(sizes.sidebarWidth).toBe(232); expect(sizes.headerHeight).toBe(64); }
    else if (width >= 1024) { expect(sizes.sidebarWidth).toBe(208); expect(sizes.headerHeight).toBe(64); }
    else if (width >= 768) { expect(sizes.sidebarWidth).toBe(64); expect(sizes.headerHeight).toBe(56); }
    else { expect(sizes.sidebarRight, `mobile drawer was visible at ${width}px: ${JSON.stringify(sizes)}`).toBeLessThanOrEqual(0); expect(sizes.contentOffset).toBe(0); expect(sizes.headerHeight).toBe(56); }
    await page.screenshot({ path: testInfo.outputPath(`M02-${width}x${height}.png`), fullPage: true });
  }
});

test('M02-T05 sign-in, setup, overview, and projects have no serious or critical axe violations', async ({ page }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id)).toEqual([]);
  await page.addInitScript((memberships) => sessionStorage.setItem('agentseal_memberships', JSON.stringify(memberships)), [
    { tenant_id: identity.tenantId, tenant_name: 'Example Engineering', roles: ['owner'] },
  ]);
  await page.goto('/setup');
  await expect(page.getByRole('button', { name: 'Open Example Engineering' })).toBeVisible();
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id)).toEqual([]);
  await signedIn(page, true);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id)).toEqual([]);
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id)).toEqual([]);
});

test('M02-T06 API failure shows persistent retry and no fabricated KPIs', async ({ page }) => {
  await signedIn(page);
  await page.goto('/overview');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByText(/could not load workspace activity/i)).toBeVisible();
  await expect(page.getByText(/\$\d+|\b\d+ running\b|\b\d+ awaiting review\b/i)).toHaveCount(0);
});

test('M02-T07 navigation uses real links and marks the current page', async ({ page }) => {
  await signedIn(page);
  await page.goto('/overview');
  const overview = page.getByRole('link', { name: 'Overview', exact: true });
  await expect(overview).toHaveAttribute('href', '/overview');
  await expect(overview).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('link', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: 'Open navigation' });
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.locator('.mobile-menu')).toHaveAttribute('aria-label', 'Close navigation');
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('link', { name: 'Overview', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('M02-T09 organization setup submits its selected membership to the validation endpoint', async ({ page }) => {
  await page.addInitScript((memberships) => sessionStorage.setItem('agentseal_memberships', JSON.stringify(memberships)), [
    { tenant_id: identity.tenantId, tenant_name: 'Example Engineering', roles: ['owner'] },
  ]);
  await page.route('**/api/auth/select-tenant', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ tenantId: identity.tenantId });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tenantId: identity.tenantId }) });
  });
  await signedIn(page);
  await page.goto('/setup');
  await expect(page.getByRole('heading', { name: 'Choose your organization' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Example Engineering' }).click();
  await expect(page).toHaveURL(/\/overview$/);
});

test('M02-T10 sign-in displays API rejection without claiming authentication', async ({ page }) => {
  await page.route('**/api/auth/login', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Email or password is incorrect.' }) }));
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill('dev@example.test');
  await page.getByLabel('Password').fill('incorrect-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.form-error')).toHaveText('Email or password is incorrect.');
  await expect(page).toHaveURL(/\/sign-in$/);
});
