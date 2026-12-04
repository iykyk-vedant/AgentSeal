import assert from 'node:assert/strict';
import test from 'node:test';
import { createTask, deposit, fixture, pool, wallet, billingService } from './helpers.mjs';
import { transitionTask } from '../../apps/api/src/tasks/service.ts';

async function settle(input) {
  const service=await billingService();
  assert.equal(typeof service?.settleTaskReservation,'function','billing service must expose settlement to the trusted internal runner, not a customer API');
  return service.settleTaskReservation(input,pool);
}

test('M04-T04 settlement retry does not double-charge a reservation', async () => {
  const actor=await fixture();
  assert.equal((await deposit(actor,'m04-settle-funds',100)).statusCode,201);
  const created=await createTask(actor);
  assert.equal(created.statusCode,201,created.body);
  const taskId=created.json().task.id;
  const input={tenantId:actor.tenantId,taskId,actualActiveMinutes:30,auditPerformed:false,executionStarted:true,outcome:'FAILED'};
  const first=await settle(input);
  const retry=await settle(input);
  assert.equal(first.chargeCents,12);
  assert.equal(first.releasedCents,23);
  assert.equal(retry.chargeCents,first.chargeCents);
  assert.equal(retry.idempotent,true);
  assert.equal((await wallet(actor)).json().wallet.consumedCents,12);
});

test('M04-T05 75 minutes plus closeout charge 35 cents and leave 8 dollars 45 cents', async () => {
  const actor=await fixture();
  assert.equal((await deposit(actor,'m04-example-funds',1000)).statusCode,201);
  const billing=await billingService();
  assert.equal(typeof billing?.settleTaskReservation,'function','trusted settlement service must exist');
  for(let index=0;index<10;index++){
    const previous=await createTask(actor);
    assert.equal(previous.statusCode,201,previous.body);
    await settle({tenantId:actor.tenantId,taskId:previous.json().task.id,actualActiveMinutes:30,auditPerformed:false,executionStarted:true,outcome:'FAILED'});
  }
  const task=await createTask(actor);
  assert.equal(task.statusCode,201,task.body);
  const result=await settle({tenantId:actor.tenantId,taskId:task.json().task.id,actualActiveMinutes:75,auditPerformed:true,executionStarted:true,outcome:'COMPLETED'});
  assert.equal(result.monitoringCents,25);
  assert.equal(result.closeoutCents,10);
  assert.equal(result.chargeCents,35);
  const summary=(await wallet(actor)).json().wallet;
  assert.equal(summary.depositedCents,1000);
  assert.equal(summary.consumedCents,155);
  assert.equal(summary.availableCents,845);
  assert.equal(summary.reservedCents,0);
});

test('M04-T06 completed monitoring settles before review and waiting for approval adds no charge', async () => {
  const actor=await fixture();
  assert.equal((await deposit(actor,'m04-review-funds',100)).statusCode,201);
  const created=await createTask(actor);
  assert.equal(created.statusCode,201,created.body);
  const taskId=created.json().task.id;
  const started=await transitionTask({tenantId:actor.tenantId,taskId,expectedState:'QUEUED',nextState:'RUNNING',actorUserId:actor.userId},pool);
  assert.equal(started.changed,true);
  await settle({tenantId:actor.tenantId,taskId,actualActiveMinutes:75,auditPerformed:true,executionStarted:true,outcome:'COMPLETED'});
  const beforeReview=(await wallet(actor)).json().wallet;
  const review=await transitionTask({tenantId:actor.tenantId,taskId,expectedState:'RUNNING',nextState:'REVIEW_REQUIRED',actorUserId:actor.userId},pool);
  assert.equal(review.changed,true);
  const whileWaiting=(await wallet(actor)).json().wallet;
  assert.equal(whileWaiting.consumedCents,beforeReview.consumedCents);
  assert.equal(whileWaiting.reservedCents,0);
  assert.equal(whileWaiting.availableCents,beforeReview.availableCents);
});

test('M04-T07 cancelled work charges measured time and shutdown while releasing unused reservation', async () => {
  const actor=await fixture();
  assert.equal((await deposit(actor,'m04-cancel-funds',100)).statusCode,201);
  const created=await createTask(actor);
  assert.equal(created.statusCode,201,created.body);
  const result=await settle({tenantId:actor.tenantId,taskId:created.json().task.id,actualActiveMinutes:15,auditPerformed:false,executionStarted:true,outcome:'CANCELLED'});
  assert.equal(result.monitoringCents,5);
  assert.equal(result.closeoutCents,2);
  assert.equal(result.chargeCents,7);
  assert.equal(result.releasedCents,28);
  const summary=(await wallet(actor)).json().wallet;
  assert.equal(summary.reservedCents,0);
  assert.equal(summary.consumedCents,7);
  assert.equal(summary.availableCents,93);
});

test('M04-T08 customer liability remains distinct from revenue and temporary reservations', async () => {
  const actor=await fixture();
  assert.equal((await deposit(actor,'m04-liability-funds',1000)).statusCode,201);
  const created=await createTask(actor);
  assert.equal(created.statusCode,201,created.body);
  const reserved=(await wallet(actor)).json().wallet;
  assert.equal(reserved.customerLiabilityCents,1000);
  assert.equal(reserved.earnedRevenueCents,0);
  assert.equal(reserved.reservedCents,35);
  assert.equal(reserved.availableCents,965);
  await settle({tenantId:actor.tenantId,taskId:created.json().task.id,actualActiveMinutes:75,auditPerformed:true,executionStarted:true,outcome:'COMPLETED'});
  const settled=(await wallet(actor)).json().wallet;
  assert.equal(settled.customerLiabilityCents,965);
  assert.equal(settled.earnedRevenueCents,35);
  assert.equal(settled.reservedCents,0);
  assert.equal(settled.availableCents,965);
});
