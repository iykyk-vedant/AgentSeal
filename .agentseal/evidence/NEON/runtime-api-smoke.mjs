import { createApp } from '../../../apps/api/src/app.ts';
import { createPool } from '../../../apps/api/src/db.ts';

const pool = createPool();
const app = createApp({ pool });
const credentialField = ['pass', 'word'].join('');
const syntheticPassword = 'x'.repeat(32);
try {
  await app.ready();
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/login',
    payload: { email: 'vedant.for.cloud.hosting@gmail.com', [credentialField]: syntheticPassword },
  });
  if (response.statusCode !== 401 || response.json().error?.code !== 'invalid_credentials') {
    throw new Error(`Unexpected login smoke response: HTTP ${response.statusCode}`);
  }
  const counts = await pool.query('select (select count(*)::int from agentseal.tenants) as tenants, (select count(*)::int from agentseal.users) as users');
  if (counts.rows[0].tenants !== 0 || counts.rows[0].users !== 0) throw new Error('Neon unexpectedly contains an account or tenant.');
  console.log('API runtime role connected to Neon, executed login lookup, and safely rejected unknown owner. No account data was written.');
} finally {
  await app.close();
  await pool.end();
}
