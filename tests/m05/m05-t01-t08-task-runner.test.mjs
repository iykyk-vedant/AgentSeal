import assert from 'node:assert/strict';
import test from 'node:test';
import { app, createTask, fixture, pool, runnerState, waitForRun } from './helpers.mjs';

function resetRunner() {
  runnerState.available = true;
  runnerState.hold = false;
  runnerState.release = undefined;
  runnerState.calls = [];
  runnerState.taskAtStart = undefined;
}

test('M05-T01 task run uses a stored snapshot, captures the agent result, and freezes without authorizing release', async () => {
  resetRunner();
  const actor = await fixture();
  const created = await createTask(actor);
  assert.equal(created.statusCode, 201, created.body);
  const task = created.json().task;
  const response = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(response.statusCode, 202, response.body);
  const run = await waitForRun(task.id);
  assert.equal(run.status, 'COMPLETED_UNAUDITED');
  assert.equal(run.result.exitCode, 0);
  assert.deepEqual(run.result.changedFiles, ['sample.py']);
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'FROZEN');
  assert.equal((await pool.query("SELECT status FROM agentseal.credit_reservations WHERE task_id=$1", [task.id])).rows[0].status, 'ACTIVE');
});

test('M05-T05 a second active run for a project is rejected without a duplicate VM launch', async () => {
  resetRunner();
  runnerState.hold = true;
  const actor = await fixture();
  const firstTask = (await createTask(actor)).json().task;
  const first = await app.inject({ method: 'POST', url: `/v1/tasks/${firstTask.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(first.statusCode, 202, first.body);
  for (let i = 0; i < 20 && !runnerState.release; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(typeof runnerState.release, 'function', 'first runner must be active before the collision attempt');
  const secondTask = (await createTask(actor)).json().task;
  const second = await app.inject({ method: 'POST', url: `/v1/tasks/${secondTask.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(second.statusCode, 409, second.body);
  assert.equal(runnerState.calls.length, 1);
  runnerState.release();
  await waitForRun(firstTask.id);
});

test('M05-T06 the original prompt and digest are visible in RUNNING state before the runner receives control', async () => {
  resetRunner();
  const actor = await fixture();
  const prompt = 'Preserve the test file and implement is_even for negative and positive integers.';
  const created = await createTask(actor, prompt);
  const task = created.json().task;
  const response = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(response.statusCode, 202, response.body);
  for (let i = 0; i < 20 && !runnerState.taskAtStart; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(runnerState.taskAtStart.rows[0].state, 'RUNNING');
  assert.equal(runnerState.taskAtStart.rows[0].prompt, prompt);
  assert.equal(runnerState.taskAtStart.rows[0].prompt_sha256, task.promptSha256);
  await waitForRun(task.id);
  assert.equal((await pool.query('SELECT prompt,prompt_sha256 FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].prompt, prompt);
});

test('M05-T07 an unavailable runner and missing snapshot both fail closed', async () => {
  resetRunner();
  runnerState.available = false;
  const actor = await fixture();
  const created = await createTask(actor);
  const task = created.json().task;
  const offline = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(offline.statusCode, 503, offline.body);
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'QUEUED');

  runnerState.available = true;
  const noSnapshotActor = await fixture({ snapshot: false });
  const noSnapshotTask = (await createTask(noSnapshotActor)).json().task;
  const noSnapshot = await app.inject({ method: 'POST', url: `/v1/tasks/${noSnapshotTask.id}/run`, headers: noSnapshotActor.headers, payload: {} });
  assert.equal(noSnapshot.statusCode, 409, noSnapshot.body);
  assert.equal(runnerState.calls.length, 0);
});

test('M05-T04 a reconnect cursor receives only later run events and the terminal status', async () => {
  resetRunner();
  const actor = await fixture();
  const task = (await createTask(actor)).json().task;
  const started = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(started.statusCode, 202, started.body);
  await waitForRun(task.id);
  const events = await app.inject({ method: 'GET', url: `/v1/tasks/${task.id}/events?after=1`, headers: actor.headers });
  assert.equal(events.statusCode, 200);
  assert.match(events.headers['content-type'], /text\/event-stream/);
  assert.match(events.body, /id: 2/);
  assert.match(events.body, /COMPLETED_UNAUDITED/);
  assert.doesNotMatch(events.body, /id: 1\n/);
});

test('an authorized cancellation confirms a terminal stop and prevents a late success from freezing the task', async () => {
  resetRunner(); runnerState.hold = true;
  const actor = await fixture();
  const task = (await createTask(actor)).json().task;
  const started = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/run`, headers: actor.headers, payload: {} });
  assert.equal(started.statusCode, 202, started.body);
  for (let i = 0; i < 20 && !runnerState.release; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const stopped = await app.inject({ method: 'POST', url: `/v1/tasks/${task.id}/cancel`, headers: actor.headers, payload: {} });
  assert.equal(stopped.statusCode, 200, stopped.body);
  assert.equal((await pool.query('SELECT state FROM agentseal.tasks WHERE id=$1', [task.id])).rows[0].state, 'CANCELLED');
  assert.equal((await pool.query('SELECT status,outcome FROM agentseal.credit_reservations WHERE task_id=$1', [task.id])).rows[0].status, 'SETTLED');
  assert.equal((await pool.query('SELECT status,outcome FROM agentseal.credit_reservations WHERE task_id=$1', [task.id])).rows[0].outcome, 'CANCELLED');
  runnerState.release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await pool.query('SELECT status FROM agentseal.task_runs WHERE task_id=$1', [task.id])).rows[0].status, 'CANCELLED');
});
