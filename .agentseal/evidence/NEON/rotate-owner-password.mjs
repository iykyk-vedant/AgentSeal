import { createPool } from '../../../apps/api/src/db.ts';
import { hashPassword, verifyPassword } from '../../../apps/api/src/auth/service.ts';

const email = process.env.AGENTSEAL_BOOTSTRAP_EMAIL?.trim().toLowerCase();
const password = process.env.AGENTSEAL_BOOTSTRAP_PASSWORD;
if (!email || !password || password.length < 12 || password.length > 1024) {
  throw new Error('Owner password rotation requires the configured email and a valid local password.');
}
const pool = createPool();
const client = await pool.connect();
let userId;
try {
  await client.query('begin');
  await client.query("select pg_advisory_xact_lock(hashtextextended('agentseal:owner-password-rotation', 0))");
  const user = await client.query('select id from agentseal.users where lower(email) = $1 for update', [email]);
  if (user.rowCount !== 1) throw new Error('Expected exactly one configured owner account.');
  userId = user.rows[0].id;
  const passwordHash = await hashPassword(password);
  await client.query('update agentseal.users set password_hash = $2 where id = $1', [userId, passwordHash]);
  await client.query('delete from agentseal.sessions where user_id = $1', [userId]);
  await client.query('commit');
} catch (error) {
  await client.query('rollback').catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}

const verifyPool = createPool();
try {
  const result = await verifyPool.query('select password_hash from agentseal.users where id = $1', [userId]);
  if (result.rowCount !== 1 || !(await verifyPassword(password, result.rows[0].password_hash))) {
    throw new Error('Rotated password verification failed.');
  }
  const sessions = await verifyPool.query('select count(*)::int as n from agentseal.sessions where user_id = $1', [userId]);
  if (sessions.rows[0].n !== 0) throw new Error('Existing owner sessions were not fully revoked.');
  console.log('Owner password rotated, new hash verified, and existing sessions revoked. Password was not printed.');
} finally {
  await verifyPool.end();
}
