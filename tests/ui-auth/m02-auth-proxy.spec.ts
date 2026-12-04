import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { afterAll, beforeAll, expect, test } from '@playwright/test';
import { Pool } from 'pg';

const connectionString = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test';
const parsedConnection = new URL(connectionString);
assert.ok(['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsedConnection.hostname) && parsedConnection.pathname === '/agentseal_m01_test', 'M02 auth fixtures only use the isolated loopback agentseal_m01_test database');
const pool = new Pool({ connectionString });
const userId = randomUUID();
const organizationOne = randomUUID();
const organizationTwo = randomUUID();
const foreignOrganization = randomUUID();
const email = `agentseal-m02-${randomUUID()}@example.test`;
const password = randomBytes(20).toString('base64url');

beforeAll(async () => {
  const migration = spawnSync('pnpm', ['--filter', '@agentseal/api', 'db:migrate'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: connectionString }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (migration.status !== 0) throw new Error(`Local API migration failed with exit ${migration.status}.`);
  await pool.query('INSERT INTO agentseal.tenants(id, name) VALUES ($1, $2), ($3, $4), ($5, $6)', [
    organizationOne, 'M02 Test Organization One', organizationTwo, 'M02 Test Organization Two', foreignOrganization, 'M02 Foreign Organization',
  ]);
  const salt = randomBytes(16).toString('base64url');
  const passwordHash = `scrypt$${salt}$${scryptSync(password, salt, 32).toString('hex')}`;
  await pool.query('INSERT INTO agentseal.users(id, email, password_hash) VALUES ($1, $2, $3)', [userId, email, passwordHash]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id, user_id) VALUES ($1, $3), ($2, $3)', [organizationOne, organizationTwo, userId]);
  await pool.query("INSERT INTO agentseal.membership_roles(tenant_id, user_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'reviewer')", [organizationOne, organizationTwo, userId]);
});

afterAll(async () => {
  await pool.query('DELETE FROM agentseal.users WHERE id = $1', [userId]);
  await pool.query('DELETE FROM agentseal.tenants WHERE id = ANY($1::uuid[])', [[organizationOne, organizationTwo, foreignOrganization]]);
  await pool.end();
});

test('M02 auth proxy signs in, selects a verified tenant, loads real empty project data, and logs out', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/setup$/);
  const session = await page.context().cookies();
  expect(session.find((cookie) => cookie.name === 'agentseal_session')?.httpOnly).toBe(true);
  expect(session.some((cookie) => cookie.name === 'agentseal_tenant')).toBe(false);

  await page.getByRole('button', { name: 'Open M02 Test Organization One' }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.locator('.metric-card').first().locator('span')).toHaveText('Connected projects');
  await expect(page.locator('.metric-card').first().locator('strong')).toHaveText('0');
  const selectedCookies = await page.context().cookies();
  expect(selectedCookies.find((cookie) => cookie.name === 'agentseal_tenant')?.httpOnly).toBe(true);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect((await page.context().cookies()).some((cookie) => cookie.name === 'agentseal_session')).toBe(false);
});

test('M02 auth proxy refuses a tenant outside the signed-in memberships', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/setup$/);
  const response = await page.request.post('/api/auth/select-tenant', { data: { tenantId: foreignOrganization } });
  expect(response.status()).toBe(401);
  expect((await page.context().cookies()).some((cookie) => cookie.name === 'agentseal_tenant')).toBe(false);
  await expect(page.getByRole('heading', { name: 'Choose your organization' })).toBeVisible();
});

test('M02 setup allows logout before choosing a tenant', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect((await page.context().cookies()).some((cookie) => cookie.name === 'agentseal_session')).toBe(false);
});

test('M04 authenticated wallet proxy forwards only the selected tenant and returns actual local wallet data', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByRole('button', { name: 'Open M02 Test Organization One' }).click();
  await expect(page).toHaveURL(/\/overview$/);
  const response=await page.request.get('/api/wallet');
  expect(response.status()).toBe(200);
  const body=await response.json();
  expect(body.wallet.dataSource).toBe('live');
  expect(body.wallet.availableCents).toBe(0);
  expect(body.wallet.reservedCents).toBe(0);
  const noTenant=await page.request.get('/api/wallet',{headers:{cookie:''}});
  expect(noTenant.status()).toBe(401);
});
