import { hashSessionToken } from '../../../apps/api/src/auth/service.ts';
import { createApp } from '../../../apps/api/src/app.ts';
import { createPool } from '../../../apps/api/src/db.ts';

const email = process.env.AGENTSEAL_BOOTSTRAP_EMAIL;
const password = process.env.AGENTSEAL_BOOTSTRAP_PASSWORD;
if (!email || !password) throw new Error('Owner sign-in verification requires the local bootstrap environment.');
const pool = createPool();
const app = createApp({ pool });
let rawSession;
try {
  await app.ready();
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } });
  if (login.statusCode !== 200) throw new Error(`Owner login returned HTTP ${login.statusCode}.`);
  const body = login.json();
  rawSession = body.sessionToken;
  const membership = body.memberships?.[0];
  if (!rawSession || !membership?.tenant_id || !membership.roles?.includes('owner')) throw new Error('Owner login did not return an owner membership.');
  const me = await app.inject({
    method: 'GET',
    url: '/v1/auth/me',
    headers: { authorization: `Bearer ${rawSession}`, 'x-tenant-id': membership.tenant_id },
  });
  if (me.statusCode !== 200 || !me.json().roles?.includes('owner')) throw new Error('Authenticated owner identity verification failed.');
  const logout = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { authorization: `Bearer ${rawSession}` } });
  if (logout.statusCode !== 204) throw new Error('Owner session revocation failed.');
  const remaining = await pool.query('select count(*)::int as n from agentseal.sessions where token_hash = $1', [hashSessionToken(rawSession)]);
  if (remaining.rows[0].n !== 0) throw new Error('Revoked owner session remains in Neon.');
  const counts = await pool.query(`select
    (select count(*)::int from agentseal.tenants) as tenants,
    (select count(*)::int from agentseal.users) as users,
    (select count(*)::int from agentseal.memberships) as memberships,
    (select count(*)::int from agentseal.membership_roles where role = 'owner') as owners`);
  console.log(JSON.stringify({ login: 'passed', identity: 'owner', sessionRevocation: 'passed', counts: counts.rows[0] }, null, 2));
} finally {
  await app.close();
  await pool.end();
}
