import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateGcpSmokeCost, validateRunnerConfiguration } from '../../apps/api/src/tasks/gcp-runner.ts';
import { M05_LIVE_COST_CAP_USD, M05_LIVE_TASK_RUNTIME_MINUTES, M05_LIVE_VM_RUNTIME_MINUTES } from './live-run-config.mjs';

test('M05 live task deadline leaves orchestration headroom within the authorized VM and cost ceilings', () => {
  assert.equal(M05_LIVE_TASK_RUNTIME_MINUTES, 11, 'the API task deadline must cover the observed 10-minute VM run plus teardown margin');
  assert.equal(M05_LIVE_VM_RUNTIME_MINUTES, 15);
  const config = validateRunnerConfiguration({ projectId: 'basebugbunty', zone: 'us-central1-a', maximumRuntimeMinutes: M05_LIVE_VM_RUNTIME_MINUTES, maximumCostUsd: M05_LIVE_COST_CAP_USD });
  assert.equal(estimateGcpSmokeCost(config, M05_LIVE_VM_RUNTIME_MINUTES, 1), 0.2483);
  assert.ok(M05_LIVE_TASK_RUNTIME_MINUTES < M05_LIVE_VM_RUNTIME_MINUTES);
});
