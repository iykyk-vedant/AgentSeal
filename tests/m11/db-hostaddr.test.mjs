import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPoolConfig } from '../../apps/api/src/db.ts';
test('M11-T05 blank optional DATABASE_HOSTADDR preserves the URL loopback host', () => {
  const config = buildPoolConfig('postgresql://postgres@127.0.0.1:55432/agentseal_m11_test', '');
  assert.equal(config.host, '127.0.0.1');
});
