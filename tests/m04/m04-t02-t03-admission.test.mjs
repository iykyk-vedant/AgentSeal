import assert from 'node:assert/strict';
import test from 'node:test';
import { createTask, deposit, fixture, pool, wallet } from './helpers.mjs';

test('M04-T02 concurrent reservations cannot exceed a customer credit balance', async () => {
  const actor=await fixture();
  const receipt=await deposit(actor,'m04-concurrent-funds',35);
  assert.equal(receipt.statusCode,201,receipt.body);
  const results=await Promise.all([createTask(actor),createTask(actor)]);
  assert.deepEqual(results.map((result)=>result.statusCode).sort(),[201,402]);
  const tasks=await pool.query('SELECT id FROM agentseal.tasks WHERE tenant_id=$1',[actor.tenantId]);
  assert.equal(tasks.rowCount,1);
  const summary=(await wallet(actor)).json().wallet;
  assert.equal(summary.reservedCents,35);
  assert.equal(summary.availableCents,0);
});

test('M04-T03 insufficient credits deny admission before task or queue event creation', async () => {
  const actor=await fixture();
  const result=await createTask(actor);
  assert.equal(result.statusCode,402,result.body);
  assert.equal(result.json().error.code,'insufficient_credits');
  assert.equal((await pool.query('SELECT id FROM agentseal.tasks WHERE tenant_id=$1',[actor.tenantId])).rowCount,0);
  assert.equal((await pool.query("SELECT id FROM agentseal.outbox_events WHERE tenant_id=$1 AND event_type='task.created'",[actor.tenantId])).rowCount,0);
});

test('M04-T09 daily task spending limit is enforced atomically', async () => {
  const actor=await fixture();
  const receipt=await deposit(actor,'m04-daily-limit-funds',3000);
  assert.equal(receipt.statusCode,201,receipt.body);
  const results=[];
  for(let index=0;index<58;index++) results.push(await createTask(actor));
  assert.ok(results.slice(0,57).every((result)=>result.statusCode===201),results.map((result)=>result.statusCode).join(','));
  assert.equal(results[57].statusCode,429,results[57].body);
  assert.equal(results[57].json().error.code,'daily_limit_exceeded');
});
