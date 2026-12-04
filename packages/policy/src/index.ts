import { createHash, sign, verify, type KeyObject } from 'node:crypto';
import { isAbsolute, win32 } from 'node:path';

export type MandatoryState = 'PASS' | 'FAIL' | 'UNKNOWN';
export interface AuditInput {
  applicable: number;
  earned: number;
  hardViolations: Array<{ code: string; evidenceId: string }>;
  mandatory: Array<{ id: string; state: MandatoryState }>;
  evidenceComplete: boolean;
}
export interface AuditResult {
  score: number;
  findings: Array<{ code: string; severity: 'CRITICAL'; evidenceId: string }>;
  blockers: string[];
  releaseReady: boolean;
}

export function evaluateAudit(input: AuditInput): AuditResult {
  if (!Number.isFinite(input.applicable) || input.applicable <= 0 || !Number.isFinite(input.earned) || input.earned < 0 || input.earned > input.applicable) throw new Error('Invalid audit rubric totals.');
  const findings = input.hardViolations.map((violation) => ({ ...violation, severity: 'CRITICAL' as const }));
  const blockers = [
    ...findings.map((finding) => `hard_violation:${finding.code}`),
    ...input.mandatory.filter((check) => check.state !== 'PASS').map((check) => `mandatory_${check.state.toLowerCase()}:${check.id}`),
    ...(!input.evidenceComplete ? ['evidence_incomplete'] : []),
  ];
  return { score: Math.round((input.earned / input.applicable) * 100), findings, blockers, releaseReady: blockers.length === 0 };
}

export function canApprove(input: { audit: AuditResult; actorRoles: string[]; reviewerAcknowledged: boolean; actorUserId?: string; taskOwnerUserId?: string; isAgent?: boolean }): boolean {
  return input.audit.releaseReady && input.reviewerAcknowledged && !input.isAgent && !(input.actorUserId && input.actorUserId === input.taskOwnerUserId) && input.actorRoles.some((role) => role === 'reviewer' || role === 'owner');
}

const digestPattern = /^[a-f0-9]{64}$/;
interface ReleasePayload { schema: 'agentseal.release.v1'; tenantId: string; taskId: string; baseDigest: string; patchDigest: string; reportDigest: string; policyVersion: string }
export interface SignedRelease extends ReleasePayload { signature: string; releaseDigest: string }
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).filter(([key]) => key !== 'signature' && key !== 'releaseDigest').sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${JSON.stringify(key)}:${canonical(value)}`).join(',')}}`;
}
export function createRelease(input: { tenantId: string; taskId: string; baseDigest: string; patchDigest: string; reportDigest: string; policyVersion: string; signingKey: KeyObject }): SignedRelease {
  for (const digest of [input.baseDigest, input.patchDigest, input.reportDigest]) if (!digestPattern.test(digest)) throw new Error('Invalid release digest.');
  if (!input.tenantId || !input.taskId || !input.policyVersion || input.signingKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid release signing input.');
  const payload: ReleasePayload = { schema: 'agentseal.release.v1', tenantId: input.tenantId, taskId: input.taskId, baseDigest: input.baseDigest, patchDigest: input.patchDigest, reportDigest: input.reportDigest, policyVersion: input.policyVersion };
  const bytes = Buffer.from(`agentseal:release:v1\0${canonical(payload)}`);
  return { ...payload, signature: sign(null, bytes, input.signingKey).toString('base64url'), releaseDigest: createHash('sha256').update(bytes).digest('hex') };
}
export function verifyRelease(release: SignedRelease, publicKey: KeyObject): boolean {
  try {
    if (release.schema !== 'agentseal.release.v1' || publicKey.asymmetricKeyType !== 'ed25519' || ![release.baseDigest, release.patchDigest, release.reportDigest].every((digest) => digestPattern.test(digest))) return false;
    const payload = { schema: release.schema, tenantId: release.tenantId, taskId: release.taskId, baseDigest: release.baseDigest, patchDigest: release.patchDigest, reportDigest: release.reportDigest, policyVersion: release.policyVersion };
    const bytes = Buffer.from(`agentseal:release:v1\0${canonical(payload)}`);
    return createHash('sha256').update(bytes).digest('hex') === release.releaseDigest && verify(null, bytes, publicKey, Buffer.from(release.signature, 'base64url'));
  } catch { return false; }
}

export interface PullChange { path: string; content: string | null; expectedCurrentDigest?: string; currentDigest?: string | null }
export function planSafePull(input: { approved: boolean; changes: PullChange[] }): PullChange[] {
  if (!input.approved) throw new Error('An approved signed release is required before pull.');
  if (!Array.isArray(input.changes) || input.changes.length === 0) throw new Error('Release has no changes to pull.');
  const seen = new Set<string>();
  for (const change of input.changes) {
    const path = change.path.replaceAll('\\', '/');
    const normalized = win32.normalize(path);
    if (!path || isAbsolute(path) || /^[A-Za-z]:/.test(path) || normalized === '..' || normalized.startsWith('../') || path.split('/').some((part) => !part || part === '.' || part === '..') || path.includes('\0')) throw new Error(`Unsafe release path: ${change.path}`);
    if (seen.has(path)) throw new Error(`Duplicate release path: ${change.path}`);
    seen.add(path);
    if (change.expectedCurrentDigest !== undefined && change.expectedCurrentDigest !== change.currentDigest) throw new Error(`Local conflict at ${change.path}; no files were changed.`);
    if (change.content !== null && typeof change.content !== 'string') throw new Error('Invalid release file content.');
  }
  return input.changes.map((change) => ({ ...change }));
}


export * from './treasury.js';
