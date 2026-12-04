import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

async function saveScreenshot(page: import('@playwright/test').Page, fileName: string) {
  const directory = resolve(process.cwd(), '../../.agentseal/evidence/M08/ui');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, fileName), fullPage: true });
}

const ownerIdentity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] };
const developerIdentity = { userId: 'a1cbfa33-a48b-4dbb-9bf1-724ea6c62e58', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['developer'] };

const economicsPayload = {
  dataSource: 'fixture',
  network: 'testnet',
  observerAccountId: '0.0.5001',
  treasuryAccountId: '0.0.2002',
  signerConfigured: true,
  hcsConfigured: true,
  hcsTopicId: '0.0.11717278',
  policySummary: {
    allowedRecipients: ['0.0.6001'],
    allowedAssets: ['HBAR', '0.0.999'],
    perTxCapCents: 200,
    dailyBudgetCapCents: 500,
    dailySpentCents: 15,
  },
  summary: {
    depositedCents: 1000,
    earnedRevenueCents: 35,
    customerLiabilityCents: 965,
    activeReservedCents: 0,
    availableCustomerCreditsCents: 965,
    workingCapitalFundedCents: 500,
    workingCapitalSpentCents: 0,
    remainingWorkingCapitalCents: 500,
    earnedFundedExpensesCents: 15,
    directProviderExpensesCents: 15,
    totalFeesCents: 1,
    contributionCents: 19,
    remainingEarnedAllocationCents: 20,
    dailySpentCents: 15,
    dailyBudgetCapCents: 500,
    perTxCapCents: 200,
  },
  reconciliation: {
    invariants: {
      reconciled: true,
      noLiabilityCommingling: true,
      nonNegativeBalances: true,
    },
  },
  deposits: [
    {
      id: 'dep-1',
      network: 'testnet',
      asset: '0.0.999',
      transactionId: '0.0.123@1764000000.000000001',
      recipient: '0.0.2002',
      amountCents: 1000,
      verifiedAt: '2026-12-05T00:00:00.000Z',
      hashScanUrl: 'https://hashscan.io/testnet/transaction/0.0.123%401764000000.000000001',
    },
  ],
  workingCapitalEntries: [
    {
      id: 'wc-1',
      referenceId: 'wc-seed-1',
      network: 'testnet',
      asset: 'HBAR',
      amountCents: 500,
      sourceLabel: 'Prefunded observer HBAR',
      createdAt: '2026-12-05T00:05:00.000Z',
    },
  ],
  expenses: [
    {
      id: 'exp-1',
      paymentId: 'pay-ok-1',
      network: 'testnet',
      asset: 'HBAR',
      observerAccountId: '0.0.5001',
      recipientAccountId: '0.0.6001',
      providerId: 'hedera-compute-1',
      purpose: 'audit-inference',
      fundingSource: 'earned',
      amountAtomic: '15000000',
      amountCents: 15,
      feeCents: 1,
      transactionId: '0.0.5001@1764000030.000000001',
      hashScanUrl: 'https://hashscan.io/testnet/transaction/0.0.5001%401764000030.000000001',
      status: 'CONFIRMED',
      deliveryStatus: 'DELIVERED',
      deliveryId: 'deliv-1',
      createdAt: '2026-12-05T00:10:00.000Z',
    },
  ],
  commitments: [
    {
      id: 'com-1',
      commitmentType: 'RESOURCE_PURCHASE',
      referenceId: 'pay-ok-1',
      commitmentDigest: 'a'.repeat(64),
      network: 'testnet',
      topicId: '0.0.11717278',
      topicSequence: 42,
      consensusTimestamp: '1764000031.000000001',
      transactionId: '0.0.5001@1764000031.000000001',
      hashScanUrl: 'https://hashscan.io/testnet/transaction/0.0.5001%401764000031.000000001',
      verificationState: 'VERIFIED',
      createdAt: '2026-12-05T00:10:02.000Z',
    },
  ],
};

test('M08-T07 non-operator role is denied access to Admin Economics without leaking financial figures', async ({ page }) => {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm08-dev-session', url: 'http://127.0.0.1:3105' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: developerIdentity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 965 } } }));
  await page.route('**/api/admin/economics', (route) => route.fulfill({ status: 403, json: { error: { code: 'operator_required', message: 'Only an organization owner or operator can access operating economics.' } } }));

  await page.goto('/admin/economics');
  await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
  await expect(page.getByText('hedera-compute-1')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Operating economics summary' })).toHaveCount(0);
});

test('M08-T05/T07 owner views reconciled economics, HashScan links, and passes responsive 320-1440px and axe checks', async ({ page }) => {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm08-owner-session', url: 'http://127.0.0.1:3105' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: ownerIdentity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 965 } } }));
  await page.route('**/api/admin/economics', (route) => route.fulfill({ status: 200, json: { economics: economicsPayload } }));

  await page.goto('/admin/economics');
  await expect(page.getByRole('heading', { name: 'Operating Economics' })).toBeVisible();
  await expect(page.getByText('Testnet', { exact: false }).first()).toBeVisible();

  const summary = page.getByRole('region', { name: 'Operating economics summary' });
  await expect(summary.getByText('$0.35')).toBeVisible(); // Earned revenue
  await expect(summary.getByText('$9.65')).toBeVisible(); // Customer liabilities
  await expect(summary.getByText('$0.15')).toBeVisible(); // Provider expenses
  await expect(summary.getByText('$0.01')).toBeVisible(); // Fees
  await expect(summary.getByText('$5.00', { exact: true })).toBeVisible(); // Working capital

  const hashscanLinks = page.locator('a[href^="https://hashscan.io/testnet/"]');
  expect(await hashscanLinks.count()).toBeGreaterThanOrEqual(3);

  for (const width of [320, 375, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Admin economics overflows at ' + width + 'px').toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id), 'axe violations at ' + width + 'px').toEqual([]);
    await saveScreenshot(page, 'admin-economics-' + width + '.png');
  }
});
