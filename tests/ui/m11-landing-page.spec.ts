import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

test('M11-T03 AgentSeal landing page explains the workflow and pricing accessibly at six widths', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /let coding agents work/i })).toBeVisible();
  await expect(page.getByRole('img', { name: 'AgentSeal logo' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toHaveAttribute('href', '/sign-in');
  await expect(page.getByRole('heading', { name: 'Proposed subscription plans' })).toBeVisible();
  await expect(page.locator('.landing-proposal-note')).toContainText(/not currently available for purchase/i);
  await expect(page.getByText('$0.20 per active hour')).toBeVisible();
  await expect(page.getByText('$0.08 per audit')).toBeVisible();
  await expect(page.getByText('$0.02 per started run')).toBeVisible();

  const evidenceDirectory = resolve(process.cwd(), '../../.agentseal/evidence/M11/ui');
  await mkdir(evidenceDirectory, { recursive: true });
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => ({
      fits: document.documentElement.scrollWidth <= window.innerWidth,
      elements: Array.from(document.querySelectorAll('body *'))
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 8)
        .map((element) => ({ tag: element.tagName, className: (element as HTMLElement).className })),
    }));
    expect(overflow.fits, `landing page overflow at ${width}px: ${JSON.stringify(overflow.elements)}`).toBe(true);
    const accessibility = await new AxeBuilder({ page }).analyze();
    const seriousViolations = accessibility.violations.filter((item) => ['critical', 'serious'].includes(item.impact ?? ''));
    expect(seriousViolations.map((item) => ({ id: item.id, nodes: item.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })) })), `axe violations at ${width}px`).toEqual([]);
    await page.screenshot({ path: resolve(evidenceDirectory, `landing-${width}.png`), fullPage: true });
  }

  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.landing-flow-dash')).toHaveCSS('animation-name', 'none');
});
