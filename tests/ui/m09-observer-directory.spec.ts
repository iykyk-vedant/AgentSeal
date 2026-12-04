import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const VERIFIED_OBSERVER = {
  verified: true,
  normalizedName: 'observer.agentseal.eth',
  address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  endpoint: 'https://observer.agentseal.example/audit',
  payment: { chain: 'Base (eip155:8453)', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  paymentPreferences: [
    {
      version: 1,
      chainType: 'eip155',
      chainTypeHex: '0x0000',
      chainReferenceHex: '0x2105',
      chainId: 8453,
      chainName: 'Base',
      address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      kind: 'token_or_account',
      rawHex: '0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    },
    {
      version: 1,
      chainType: 'eip155',
      chainTypeHex: '0x0000',
      chainReferenceHex: '0x01',
      chainId: 1,
      chainName: 'Ethereum',
      address: null,
      kind: 'native_chain',
      rawHex: '0x00010000010100',
    },
  ],
  ensip25: {
    evaluated: true,
    verified: true,
    key: 'agent-registration[0x00010000022105148004a169fb4a3325136eb29fa0ceb6d2e539a432][42]',
    registryErc7930: '0x00010000022105148004a169fb4a3325136eb29fa0ceb6d2e539a432',
    registryChainId: 8453,
    registryAddress: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    agentId: '42',
    value: '1',
  },
  ensip26: {
    verified: true,
    context: 'AgentSeal independent observer',
    parsedContext: null,
    webEndpoint: 'https://observer.agentseal.example/audit',
    legacyEndpoint: null,
  },
  ensip28: {
    verified: true,
    accountListed: true,
    proofType: 'eip191',
    expiresAt: '2099-01-01T00:00:00.000Z',
    signerAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  },
  ensip31: {
    verified: true,
    entries: [
      {
        version: 1,
        chainType: 'eip155',
        chainTypeHex: '0x0000',
        chainReferenceHex: '0x2105',
        chainId: 8453,
        chainName: 'Base',
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        kind: 'token_or_account',
        rawHex: '0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      },
    ],
  },
  records: [
    { key: 'addr (coinType 60)', value: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', standard: 'ENSIP-9' },
    { key: 'agent-context', value: 'AgentSeal independent observer', standard: 'ENSIP-26' },
    { key: 'agent-endpoint[web]', value: 'https://observer.agentseal.example/audit', standard: 'ENSIP-26' },
    { key: 'payment-preference', value: '0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913', standard: 'ENSIP-31' },
    { key: 'accounts[11155111]', value: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', standard: 'ENSIP-28' },
    { key: 'accounts[11155111][0x70997970c51812dc3a010c7d01b50e0d17dc79c8]', value: '{"signature":"0xdeadbeef"}', standard: 'ENSIP-28' },
    { key: 'agent-registration[0x00010000022105148004a169fb4a3325136eb29fa0ceb6d2e539a432][42]', value: '1', standard: 'ENSIP-25' },
  ],
  reasons: [],
  resolvedAt: '2026-12-04T12:00:00.000Z',
};

test('M09 observer directory blocks hiring when unverified and shows decoded ENSIP details, permission check, and hire flow when verified', async ({ page }) => {
  await page.context().addCookies([
    { name: 'agentseal_session', value: 'm09-ui-session', url: 'http://127.0.0.1:3105' },
    { name: 'agentseal_tenant', value: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', url: 'http://127.0.0.1:3105' },
  ]);
  await page.route('**/api/session/me', (route) => route.fulfill({
    status: 200,
    json: { userId: 'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57', tenantId: '0d93c2e4-762c-448b-8819-a0ec78ec3b20', roles: ['owner'] },
  }));
  await page.route('**/api/wallet', (route) => route.fulfill({
    status: 200,
    json: { wallet: { availableCents: 1000, reservedCents: 0 } },
  }));

  await page.route('**/api/observers/unverified.eth*', (route) => route.fulfill({
    status: 200,
    json: {
      observer: {
        verified: false,
        normalizedName: 'unverified.eth',
        address: '0x1111111111111111111111111111111111111111',
        endpoint: null,
        payment: null,
        paymentPreferences: [],
        records: [{ key: 'agent-endpoint[web]', value: null, standard: 'ENSIP-26' }],
        reasons: ['missing_agent_context', 'missing_agent_endpoint_web', 'missing_payment_preference'],
        resolvedAt: '2026-12-04T12:00:00.000Z',
      },
    },
  }));

  await page.route('**/api/observers/observer.agentseal.eth/permissions/check', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}') as { actor?: string };
    const authorized = body.actor?.toLowerCase() === '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
    await route.fulfill({
      status: 200,
      json: {
        permission: {
          authorized,
          role: authorized ? 'owner' : 'unauthorized',
          normalizedName: 'observer.agentseal.eth',
          node: '0x1234',
          actor: body.actor,
          owner: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
          resolver: '0x8FADE66B79cC9f707aB26799354482EB93a5B7dD',
          reasons: authorized ? [] : ['unauthorized_actor'],
          checkedKeys: ['agent-context', 'agent-endpoint[web]', 'payment-preference'],
        },
      },
    });
  });

  await page.route('**/api/observers/observer.agentseal.eth/hire', async (route) => {
    const payload = JSON.parse(route.request().postData() || '{}') as { paymentDestination?: { chainId?: number; address?: string } };
    await route.fulfill({
      status: 201,
      json: {
        hire: {
          hireId: 'hire-123',
          normalizedName: 'observer.agentseal.eth',
          address: VERIFIED_OBSERVER.address,
          endpoint: VERIFIED_OBSERVER.endpoint,
          paymentDestination: payload.paymentDestination,
          hiredAt: '2026-12-04T12:05:00.000Z',
        },
      },
    });
  });

  await page.route('**/api/observers/observer.agentseal.eth*', async (route) => {
    if (route.request().url().includes('/hire') || route.request().url().includes('/permissions')) {
      return route.fallback();
    }
    await route.fulfill({ status: 200, json: { observer: VERIFIED_OBSERVER } });
  });

  await page.goto('/observers');
  await expect(page.getByRole('heading', { name: 'Observer directory' })).toBeVisible();

  // 1. Unverified lookup disables Hire Observer
  await page.getByLabel('ENS name').fill('unverified.eth');
  await page.getByRole('button', { name: 'Look up observer' }).click();
  await expect(page.getByText('Identity not verified')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hire observer' })).toBeDisabled();

  // 2. Verified lookup with ENSIP-25 inputs displays decoded standards + permission check + hire flow
  await page.getByLabel('ENS name').fill('observer.agentseal.eth');
  await page.getByLabel('Registry chain ID (optional)').fill('8453');
  await page.getByLabel('Registry contract address (optional)').fill('0x8004A169FB4a3325136EB29fA0ceB6D2e539a432');
  await page.getByLabel('Agent ID (optional)').fill('42');
  await page.getByRole('button', { name: 'Look up observer' }).click();

  await expect(page.getByText('Verified identity')).toBeVisible();
  await expect(page.getByText(/ENSIP-25.*Verified/i)).toBeVisible();
  await expect(page.getByText(/ENSIP-28.*eip191/i)).toBeVisible();
  await expect(page.getByLabel('Decoded ENSIP verification details').getByText(/Base.*8453/)).toBeVisible();

  // Check unauthorized actor denial in permission checker, then authorized owner
  await page.getByLabel('Actor address to verify update permissions').fill('0x9999999999999999999999999999999999999999');
  await page.getByRole('button', { name: 'Check record permissions' }).click();
  await expect(page.getByText(/Update denied/i)).toBeVisible();

  await page.getByLabel('Actor address to verify update permissions').fill('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  await page.getByRole('button', { name: 'Check record permissions' }).click();
  await expect(page.getByText(/Update authorized \(owner\)/i)).toBeVisible();

  // Check Hire Observer enabled and completes selection
  const hireButton = page.getByRole('button', { name: 'Hire observer' });
  await expect(hireButton).toBeEnabled();
  await hireButton.click();
  await expect(page.getByText(/Observer hired/i)).toBeVisible();

  const evidenceDirectory = resolve(process.cwd(), '../../.agentseal/evidence/M09/ui');
  await mkdir(evidenceDirectory, { recursive: true });
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => ({
      fits: document.documentElement.scrollWidth <= window.innerWidth,
      elements: Array.from(document.querySelectorAll('body *'))
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 8)
        .map((element) => ({ tag: element.tagName, className: (element as HTMLElement).className, right: Math.round(element.getBoundingClientRect().right), text: element.textContent?.trim().slice(0, 60) })),
    }));
    expect(overflow.fits, 'observer hire page overflow at ' + width + 'px: ' + JSON.stringify(overflow.elements)).toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? '')).map((item) => item.id), 'axe violations at ' + width + 'px').toEqual([]);
    await page.screenshot({ path: resolve(evidenceDirectory, 'observer-hire-' + width + '.png'), fullPage: true });
  }
});
