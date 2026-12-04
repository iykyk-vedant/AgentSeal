import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

test('M09 observer discovery shows exact missing ENSIP keys and preserves legacy values as unverified', async ({ page }) => {
  await page.context().addCookies([{ name: 'agentseal_session', value: 'm09-ui-session', url: 'http://127.0.0.1:3105' }]);
  await page.route('**/api/session/me', (route) => route.fulfill({ status: 200, json: { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['reviewer'] } }));
  await page.route('**/api/wallet', (route) => route.fulfill({ status: 200, json: { wallet: { availableCents: 1000, reservedCents: 0 } } }));
  await page.route('**/api/observers/**', async (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe('/api/observers/Alice.eth');
    await route.fulfill({ status: 200, json: { observer: {
      verified: false,
      normalizedName: 'alice.eth',
      address: '0x1111111111111111111111111111111111111111',
      endpoint: 'https://observer.example/api',
      payment: { chain: 'hedera-testnet', asset: 'HBAR' },
      records: [
        { key: 'agent-context', value: null, standard: 'ENSIP-26' },
        { key: 'agent-endpoint[web]', value: null, standard: 'ENSIP-26' },
        { key: 'payment-preference', value: null, standard: 'ENSIP-31' },
        { key: 'accounts[11155111]', value: null, standard: 'ENSIP-28' },
        { key: 'accounts[11155111][0x1111111111111111111111111111111111111111]', value: null, standard: 'ENSIP-28' },
        { key: 'com.agentseal.endpoint', value: 'https://observer.example/api', standard: 'AgentSeal legacy' },
      ],
      reasons: ['missing_agent_context', 'missing_agent_endpoint_web', 'missing_payment_preference', 'missing_account_association_proof', 'ensip25_registry_inputs_missing'],
      resolvedAt: '2026-12-03T12:00:00.000Z',
    } } });
  });

  await page.goto('/observers');
  await expect(page.getByRole('heading', { name: 'Observer directory' })).toBeVisible();
  await page.getByLabel('ENS name').fill('Alice.eth');
  await page.getByRole('button', { name: 'Look up observer' }).click();
  await expect(page.getByText('Identity not verified')).toBeVisible();
  await expect(page.getByText('alice.eth', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'https://observer.example/api' })).toBeVisible();
  await expect(page.getByText('agent-endpoint[web]', { exact: true })).toBeVisible();
  await expect(page.getByText('MISSING (null)', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/ENSIP-25 could not be evaluated/)).toBeVisible();
  const evidenceDirectory = resolve(process.cwd(), '../../.agentseal/evidence/M09/ui');
  await mkdir(evidenceDirectory, { recursive: true });
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => ({ fits: document.documentElement.scrollWidth <= window.innerWidth, elements: Array.from(document.querySelectorAll('body *')).filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 8).map((element) => ({ tag: element.tagName, className: (element as HTMLElement).className, right: Math.round(element.getBoundingClientRect().right), text: element.textContent?.trim().slice(0, 60) })) }));
    expect(overflow.fits, 'observer page overflow at ' + width + 'px: ' + JSON.stringify(overflow.elements)).toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id), 'axe violations at ' + width + 'px').toEqual([]);
    await page.screenshot({ path: resolve(evidenceDirectory, 'observer-directory-' + width + '.png'), fullPage: true });
  }
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
});
