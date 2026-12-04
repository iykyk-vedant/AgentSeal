import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

async function saveScreenshot(page: import('@playwright/test').Page, fileName: string) {
  const directory = resolve(process.cwd(), '../../.agentseal/evidence/M08/ui');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, fileName), fullPage: true });
}

const identity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] };
const wallet = {
  currency: 'USD', dataSource: 'fixture', depositedCents: 1000, consumedCents: 0, lifetimeConsumedCents: 0,
  reservedCents: 0, customerLiabilityCents: 1000, earnedRevenueCents: 0, availableCents: 1000,
  lowBalanceThresholdCents: 100, dailyLimitCents: 2000,
  estimate: { maxActiveMinutes: 75, monitorReservedCents: 25, auditReservedCents: 8, shutdownReservedCents: 2, reservedCents: 35, activeRateCentsPerHour: 20, auditAndShutdownCents: 10 },
  receipts: [],
};

async function signedIn(page: import('@playwright/test').Page) {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm08-fixture-session', url: 'http://127.0.0.1:3105' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: identity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet } }));
}

test('M08 owner can submit a Testnet receipt for read-only verification without starting a transaction', async ({ page }) => {
  await signedIn(page);
  let submitted: unknown;
  await page.route('**/api/deposits/verify', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { deposit: { amountCents: 250, network: 'testnet' }, wallet: { ...wallet, depositedCents: 1250, customerLiabilityCents: 1250, availableCents: 1250 } } });
  });
  await page.goto('/wallet');
  await page.getByRole('button', { name: 'Add funds' }).click();
  for (const width of [320, 375, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Wallet overflows at ' + width + 'px').toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id), 'axe violations at ' + width + 'px').toEqual([]);
    await saveScreenshot(page, 'wallet-deposit-' + width + '.png');
  }
  await page.getByLabel('Mirror Node transaction ID').fill('0.0.123@1764000000.000000001');
  await page.getByRole('button', { name: 'Verify Testnet receipt' }).click();
  await expect(page.getByRole('status')).toContainText('Receipt verified');
  expect(submitted).toEqual({ network: 'testnet', transactionId: '0.0.123@1764000000.000000001' });
  await expect(page.getByRole('region', { name: 'Wallet balance summary' }).getByText('$12.50')).toBeVisible();
});

test('M08 failed receipt verification reports no credit and remains retryable', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/deposits/verify', (route) => route.fulfill({ status: 422, json: { error: { message: 'The payment receipt is not verified. No credits were added.' } } }));
  await page.goto('/wallet');
  await page.getByRole('button', { name: 'Add funds' }).click();
  await page.getByLabel('Mirror Node transaction ID').fill('0.0.123@1764000000.000000001');
  await page.getByRole('button', { name: 'Verify Testnet receipt' }).click();
  await expect(page.locator('.wallet-deposit-error')).toContainText('No credits were added');
  await expect(page.getByRole('button', { name: 'Verify Testnet receipt' })).toBeEnabled();
});
