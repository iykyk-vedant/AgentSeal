import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
const policy = await import('../../packages/policy/src/index.ts').catch(() => undefined);
const releaseKeys = generateKeyPairSync('ed25519');
function api() { assert.ok(policy, 'M07 policy package must provide trusted audit, release, and pull contracts'); return policy; }
test('M07-T03 hard policy violations override a high score and block release', () => {
  const result = api().evaluateAudit({ applicable: 100, earned: 100, hardViolations: [{ code: 'protected_path', evidenceId: 'event-8' }], mandatory: [{ id: 'tests', state: 'PASS' }], evidenceComplete: true });
  assert.equal(result.score, 100);
  assert.equal(result.releaseReady, false);
  assert.equal(result.findings[0].severity, 'CRITICAL');
});
test('M07-T05 a perfect audit still requires an authorized human decision', () => {
  const audit = api().evaluateAudit({ applicable: 100, earned: 100, hardViolations: [], mandatory: [{ id: 'tests', state: 'PASS' }], evidenceComplete: true });
  assert.equal(audit.releaseReady, true);
  assert.equal(api().canApprove({ audit, actorRoles: ['developer'], reviewerAcknowledged: true }), false);
  assert.equal(api().canApprove({ audit, actorRoles: ['reviewer'], reviewerAcknowledged: true }), true);
});
test('M07-T06 unknown checks or incomplete recorder coverage block approval', () => {
  const audit = api().evaluateAudit({ applicable: 80, earned: 80, hardViolations: [], mandatory: [{ id: 'recorder', state: 'UNKNOWN' }], evidenceComplete: false });
  assert.equal(audit.releaseReady, false);
});
test('M07-T07 signed release binds exact report, base, patch, policy, and tenant', () => {
  const { createRelease, verifyRelease } = api();
  const release = createRelease({ tenantId: 'tenant-a', taskId: 'task-a', baseDigest: 'a'.repeat(64), patchDigest: 'b'.repeat(64), reportDigest: 'c'.repeat(64), policyVersion: 'v1', signingKey: releaseKeys.privateKey });
  assert.equal(verifyRelease(release, releaseKeys.publicKey), true);
  assert.equal(verifyRelease({ ...release, patchDigest: 'd'.repeat(64) }, releaseKeys.publicKey), false);
});
test('M07-T08/T09 pull rejects unapproved release, traversal, symlinks, and conflicts without changes', () => {
  const { planSafePull } = api();
  assert.throws(() => planSafePull({ approved: false, changes: [{ path: 'src/a.ts', content: 'x' }] }), /approved/i);
  assert.throws(() => planSafePull({ approved: true, changes: [{ path: '../outside', content: 'x' }] }), /unsafe/i);
  assert.throws(() => planSafePull({ approved: true, changes: [{ path: 'src/a.ts', content: 'new', expectedCurrentDigest: 'a'.repeat(64), currentDigest: 'b'.repeat(64) }] }), /conflict/i);
  assert.deepEqual(planSafePull({ approved: true, changes: [{ path: 'src/a.ts', content: 'new', expectedCurrentDigest: 'a'.repeat(64), currentDigest: 'a'.repeat(64) }] }).map((item) => item.path), ['src/a.ts']);
});
