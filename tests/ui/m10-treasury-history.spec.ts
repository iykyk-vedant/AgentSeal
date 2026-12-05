import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('M10 conversion history shows tenant-scoped quotes, verified payouts, capital and bridge state responsively', async ({ page }) => {
  await page.context().addCookies([
    { name: 'agentseal_session', value: 'm10-ui-session', url: 'http://127.0.0.1:3105' },
    { name: 'agentseal_tenant', value: '1d7af940-8f19-45c1-b8cf-b51ae969ac63', url: 'http://127.0.0.1:3105' },
  ]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: { userId: '2ca79a48-a24d-4084-8637-3b7f76e51779', tenantId: '1d7af940-8f19-45c1-b8cf-b51ae969ac63', roles: ['owner'] } }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 0 } } }));
  await page.route('**/api/treasury/history', (route) => route.fulfill({ status: 200, json: { history: {
    quotes: [{ quote_id: 'quote-base-1', chain_id: 8453, token_in: '0x1111111111111111111111111111111111111111', token_out: '0x2222222222222222222222222222222222222222', amount_in: '1000', created_at: '2026-12-05T00:00:00.000Z' }],
    swaps: [{ payment_id: 'swap-1', network: 'base', routing: 'CLASSIC', source: 'prefunded-capital', amount_cents: 120, swap_tx_hash: `0x${'a'.repeat(64)}`, created_at: '2026-12-05T00:00:00.000Z' }],
    providerPayments: [{ invoice_id: 'invoice-1', provider_id: 'compute', source: 'earned', amount_cents: 80, delivery: { delivered: true, resourceRef: 'delivery-1' }, tx_hash: `0x${'b'.repeat(64)}`, created_at: '2026-12-05T00:00:00.000Z' }],
    capital: [{ capital_id: 'capital-1', source: 'prefunded-capital', network: 'base', asset: 'USDC', amount_cents: 500, created_at: '2026-12-05T00:00:00.000Z' }],
    earnedAllocations: [{ allocation_id: 'earned-1', network: 'base', asset: 'USDC', amount_cents: 300, created_at: '2026-12-05T00:00:00.000Z' }],
    bridges: [{ bridge_id: 'bridge-1', source_network: 'base', destination_network: 'arbitrum', asset: 'USDC', expected_amount_cents: 100, destination_credited_cents: 0, status: 'PENDING', updated_at: '2026-12-05T00:00:00.000Z' }],
  } } }));

  await page.goto('/admin/treasury');
  await expect(page.getByRole('heading', { name: 'Conversion history' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quotes' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Verified' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Working capital' })).toBeVisible();
  await expect(page.getByText('Earned revenue', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('PENDING', { exact: true })).toBeVisible();
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
    await page.setViewportSize(viewport);
    const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(geometry.scroll, `horizontal page overflow at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(geometry.width + 1);
  }
  await page.getByRole('link', { name: 'Conversion history' }).focus();
  await expect(page.getByRole('link', { name: 'Conversion history' })).toBeFocused();
});
