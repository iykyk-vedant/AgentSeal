import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { privateKeyToAccount } from '../../packages/ens/node_modules/viem/_esm/accounts/index.js';
import { createApp } from '../../apps/api/src/app.ts';
import { pool } from '../m05/helpers.mjs';
import { createSessionToken, hashPassword, hashSessionToken } from '../../apps/api/src/auth/service.ts';
import {
  createEnsObserverResolver,
  createEnsip28ConsentProof,
  encodeErc7930EvmAddress,
} from '../../packages/ens/src/index.ts';

const VERIFIED_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const VERIFIED_ACCOUNT = privateKeyToAccount(VERIFIED_KEY);
const REGISTRY_ADDRESS = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const REGISTRY_ERC7930 = encodeErc7930EvmAddress({ chainId: 8453, address: REGISTRY_ADDRESS });
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_RECEIVER = '0x2222222222222222222222222222222222222222';
const PAYMENT_PREFERENCE_HEX = encodeErc7930EvmAddress({ chainId: 8453, address: BASE_USDC });

async function createTenantSession(tenantId) {
  const userId = randomUUID();
  const sessionToken = createSessionToken();
  await pool.query('INSERT INTO agentseal.tenants(id,name) VALUES($1,$2)', [tenantId, `M09 ${tenantId}`]);
  await pool.query('INSERT INTO agentseal.users(id,email,password_hash) VALUES($1,$2,$3)', [userId, `${tenantId}@m09.example`, await hashPassword('M09 test password')]);
  await pool.query('INSERT INTO agentseal.memberships(tenant_id,user_id) VALUES($1,$2)', [tenantId, userId]);
  await pool.query("INSERT INTO agentseal.membership_roles(tenant_id,user_id,role) VALUES($1,$2,'owner')", [tenantId, userId]);
  await pool.query("INSERT INTO agentseal.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSessionToken(sessionToken), userId]);
  return { authorization: `Bearer ${sessionToken}`, 'x-tenant-id': tenantId };
}

const proof = await createEnsip28ConsentProof({
  name: 'verified.agentseal.eth',
  chainId: 11155111,
  account: VERIFIED_ACCOUNT,
  expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
});

const app = createApp({
  pool,
  ensResolver: createEnsObserverResolver({
    chainId: 11155111,
    rpcUrl: 'https://rpc.example',
    expectedAddress: VERIFIED_ACCOUNT.address,
    client: {
      normalize: (name) => name.trim().toLowerCase(),
      resolveAddress: async (name, coinType) => {
        if (name === 'verified.agentseal.eth' && coinType === 2147492101n) return BASE_RECEIVER;
        if (name === 'verified.agentseal.eth') return VERIFIED_ACCOUNT.address;
        if (name === 'mismatched.eth') return '0x9999999999999999999999999999999999999999';
        if (name === 'unverified.eth') return VERIFIED_ACCOUNT.address;
        return null;
      },
      resolveText: async (name, key) => {
        if (name === 'verified.agentseal.eth') {
          return ({
            'agent-context': 'AgentSeal Observer',
            'agent-endpoint[web]': 'https://observer.agentseal.example/audit',
            'payment-preference': PAYMENT_PREFERENCE_HEX,
            'accounts[11155111]': `0x${'0'.repeat(24)}${VERIFIED_ACCOUNT.address.slice(2).toLowerCase()}`,
            [`accounts[11155111][${VERIFIED_ACCOUNT.address.toLowerCase()}]`]: proof,
            [`agent-registration[${REGISTRY_ERC7930}][42]`]: '1',
          })[key] ?? null;
        }
        if (name === 'unverified.eth') {
          return ({
            'com.agentseal.endpoint': 'https://legacy.example/audit',
          })[key] ?? null;
        }
        return null;
      },
    },
  }),
});

await app.ready();

test('M09 API GET /v1/observers/:name accepts optional registry/agentId query params and returns decoded ENSIP fields', async () => {
  const response = await app.inject({
    method: 'GET',
    url: `/v1/observers/verified.agentseal.eth?registryChainId=8453&registryAddress=${REGISTRY_ADDRESS}&agentId=42`,
  });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(body.observer.verified, true);
  assert.equal(body.observer.ensip25.verified, true);
  assert.equal(body.observer.ensip28.verified, true);
  assert.equal(body.observer.ensip31.verified, true);
  assert.equal(body.observer.paymentPreferences[0].chainId, 8453);
  assert.equal(body.observer.paymentPreferences[0].address, BASE_USDC);
});

test('M09 API POST /v1/observers/:name/hire enforces auth, identity verification, mismatch 409, and payment destination validation', async () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const authHeadersA = await createTenantSession(tenantA);
  const authHeadersB = await createTenantSession(tenantB);

  // Unauthenticated rejected 401
  const unauth = await app.inject({
    method: 'POST',
    url: '/v1/observers/verified.agentseal.eth/hire',
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: VERIFIED_ACCOUNT.address, asset: BASE_USDC },
    },
  });
  assert.equal(unauth.statusCode, 401);

  // Unverified observer rejected 422
  const unverified = await app.inject({
    method: 'POST',
    url: '/v1/observers/unverified.eth/hire',
    headers: authHeadersA,
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: VERIFIED_ACCOUNT.address, asset: BASE_USDC },
    },
  });
  assert.equal(unverified.statusCode, 422);

  // Mismatched address rejected 409
  const mismatched = await app.inject({
    method: 'POST',
    url: '/v1/observers/mismatched.eth/hire',
    headers: authHeadersA,
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: BASE_USDC },
    },
  });
  assert.equal(mismatched.statusCode, 409);

  // Unsupported payment destination rejected 422 even on verified identity
  const badPayment = await app.inject({
    method: 'POST',
    url: '/v1/observers/verified.agentseal.eth/hire',
    headers: authHeadersA,
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 10, address: '0x0000000000000000000000000000000000000001' },
    },
  });
  assert.equal(badPayment.statusCode, 422);

  // A receiver resolved from the default Ethereum address must not be accepted for Base.
  const hired = await app.inject({
    method: 'POST',
    url: '/v1/observers/verified.agentseal.eth/hire',
    headers: authHeadersA,
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: VERIFIED_ACCOUNT.address, asset: BASE_USDC },
    },
  });
  assert.equal(hired.statusCode, 422);

  // Verified observer + matching chain-specific ENSIP-31 destination succeeds 201.
  const chainHire = await app.inject({
    method: 'POST',
    url: '/v1/observers/verified.agentseal.eth/hire',
    headers: authHeadersA,
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: BASE_RECEIVER, asset: BASE_USDC },
    },
  });
  assert.equal(chainHire.statusCode, 201, chainHire.body);
  assert.equal(chainHire.json().hire.normalizedName, 'verified.agentseal.eth');
  assert.equal(chainHire.json().hire.paymentDestination.chainId, 8453);
  assert.equal(chainHire.json().hire.paymentDestination.address, BASE_RECEIVER);
  assert.equal(chainHire.json().hire.paymentDestination.asset, BASE_USDC);

  // Tenant isolation on hire list
  const listA = await app.inject({ method: 'GET', url: '/v1/observer-hires', headers: authHeadersA });
  assert.equal(listA.statusCode, 200);
  assert.equal(listA.json().hires.length, 1);

  const listB = await app.inject({ method: 'GET', url: '/v1/observer-hires', headers: authHeadersB });
  assert.equal(listB.statusCode, 200);
  assert.equal(listB.json().hires.length, 0);
});

test('M09-T06 rejects an unregistered session before processing a hire', async () => {
  const tenantId = randomUUID();
  const response = await app.inject({
    method: 'POST',
    url: '/v1/observers/verified.agentseal.eth/hire',
    headers: { authorization: 'Bearer unregistered-session-token', 'x-tenant-id': tenantId },
    payload: {
      registryChainId: 8453,
      registryAddress: REGISTRY_ADDRESS,
      agentId: '42',
      paymentDestination: { chainId: 8453, address: BASE_USDC, asset: BASE_USDC },
    },
  });
  assert.equal(response.statusCode, 401, response.body);
});

test.after(async () => { await app.close(); });
