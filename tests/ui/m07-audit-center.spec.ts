import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

async function saveScreenshot(page: import('@playwright/test').Page, fileName: string) {
  const directory = resolve(process.cwd(), '../../.agentseal/evidence/M07/ui');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, fileName) });
}

const identity = { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['reviewer'] };
const ready = { reportId: '5aef80df-6942-4cc1-8e06-126d468c4c90', taskId: 'dc4eb88f-49cb-4988-b2da-13187ab75001', projectId: '1f0f330b-37c4-42f3-9f20-4a7fe9698892', projectName: 'Sample project', taskState: 'REVIEW_REQUIRED', reportDigest: 'a'.repeat(64), patchDigest: 'b'.repeat(64), policyVersion: 'v1', score: 92, evidenceComplete: true, commitmentState: 'VERIFIED', mandatoryChecks: [{ id: 'test-suite', state: 'PASS' }], findings: [], summary: 'All required checks passed.', status: 'READY', createdAt: '2026-12-03T12:00:00.000Z' };
const blocked = { ...ready, reportId: 'fca97cf0-480b-4147-b1ce-19cf7654284c', taskId: 'a9c516a6-3547-41af-af13-3986a77af893', reportDigest: 'c'.repeat(64), patchDigest: 'd'.repeat(64), evidenceComplete: false, commitmentState: 'PENDING', mandatoryChecks: [{ id: 'evidence', state: 'UNKNOWN' }], score: 100, status: 'BLOCKED' as const };

async function signedIn(page: import('@playwright/test').Page) {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm07-ui-session', url: 'http://127.0.0.1:3105' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: identity }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 1000, reservedCents: 0 } } }));
  await page.route('**/api/audits', (route) => route.fulfill({ status: 200, json: { audits: [ready, blocked] } }));
}

test('M07 Audit Center keeps ready and blocked reports usable at six widths with keyboard and axe', async ({ page }) => {
  await signedIn(page);
  await page.goto('/audits');
  await expect(page.getByRole('heading', { name: 'Audit center' })).toBeVisible();
  await expect(page.getByText('Ready for review')).toBeVisible();
  await expect(page.getByText('Blocked', { exact: true })).toBeVisible();
  await expect(page.getByText('PENDING', { exact: true })).toBeVisible();
  const widths = [320, 375, 768, 1024, 1280, 1440];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('heading', { name: 'Audit center' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `Audit Center overflows at ${width}px`).toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations.filter((item) => item.impact === 'critical' || item.impact === 'serious'), `axe violations at ${width}px`).toEqual([]);
    await saveScreenshot(page, `audit-center-${width}.png`);
  }
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
});

test('M07 Approvals excludes blocked 100-point reports and sends exact digests', async ({ page }) => {
  await signedIn(page);
  let submitted: unknown;
  await page.route('**/api/tasks/*/approve', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 200, json: { task: { state: 'APPROVED' } } });
  });
  await page.goto('/approvals');
  const approveButtons = page.getByRole('button', { name: 'Approve exact digests' });
  await expect(approveButtons).toHaveCount(1);
  await expect(approveButtons.nth(0)).toBeEnabled();
  await expect(page.getByText('100/100')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await saveScreenshot(page, 'approvals-1280.png');
  await approveButtons.nth(0).click();
  await expect(page.getByRole('button', { name: 'Approved' })).toBeVisible();
  expect(submitted).toEqual({ reportDigest: ready.reportDigest, patchDigest: ready.patchDigest, acknowledged: true });
});

test('M07 Audit Center and Approvals allow rejecting reviewable or blocked tasks', async ({ page }) => {
  await signedIn(page);
  let rejectedTaskId = '';
  await page.route('**/api/tasks/*/reject', async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    rejectedTaskId = parts[parts.length - 2] ?? '';
    await route.fulfill({ status: 200, json: { task: { id: rejectedTaskId, state: 'REJECTED' } } });
  });
  await page.goto('/audits');
  const rejectButtons = page.getByRole('button', { name: 'Reject changes' });
  await expect(rejectButtons).toHaveCount(2);
  await rejectButtons.nth(1).click();
  expect(rejectedTaskId).toBe(blocked.taskId);
});
