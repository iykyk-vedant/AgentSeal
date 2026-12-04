import { createHash } from 'node:crypto';

export interface RunnerPatchChange { path: string; currentDigest: string | null; contentBase64: string | null }
export interface SnapshotFileDigest { path: string; sha256: string }
const digestPattern = /^[a-f0-9]{64}$/;
const protectedName = /^\.env(?:\..*)?$|\.(?:pem|key|p12|pfx|p8|jks)$/i;
const privateKeyNames = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa']);
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function safePatchPath(path: string): boolean {
  return typeof path === 'string' && path.length > 0 && path.length <= 1024 && !path.includes('\\') && !path.includes('\0') && !path.startsWith('/') && !/^[A-Za-z]:/.test(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !protectedName.test(part) && !privateKeyNames.has(part.toLowerCase()));
}

export function verifyPatchArtifact(input: { baseFiles: SnapshotFileDigest[]; changedFiles: string[]; patchChanges: RunnerPatchChange[]; artifactDigest: string }): string {
  if (!digestPattern.test(input.artifactDigest)) throw new Error('Invalid patch artifact digest.');
  const base = new Map<string, string>();
  for (const file of input.baseFiles) {
    if (!safePatchPath(file.path) || !digestPattern.test(file.sha256) || base.has(file.path)) throw new Error(`Invalid base file manifest entry: ${file.path}`);
    base.set(file.path, file.sha256);
  }
  if (!Array.isArray(input.changedFiles) || input.changedFiles.length === 0 || input.changedFiles.length > 500) throw new Error('Invalid changed file list.');
  const declared = new Set<string>();
  for (const path of input.changedFiles) {
    if (!safePatchPath(path)) throw new Error(`Unsafe changed file path: ${path}`);
    if (declared.has(path)) throw new Error(`Duplicate changed file path: ${path}`);
    declared.add(path);
  }
  if (!Array.isArray(input.patchChanges) || input.patchChanges.length === 0 || input.patchChanges.length > 500) throw new Error('Invalid patch change list.');
  const finalFiles = new Map(base);
  const seen = new Set<string>();
  for (const change of input.patchChanges) {
    if (!safePatchPath(change.path)) throw new Error(`Unsafe patch path: ${change.path}`);
    if (seen.has(change.path)) throw new Error(`Duplicate patch path: ${change.path}`);
    seen.add(change.path);
    if (!declared.has(change.path)) throw new Error(`Patch path was not declared as changed: ${change.path}`);
    const actualCurrent = base.get(change.path) ?? null;
    if (change.currentDigest !== actualCurrent) throw new Error(`Patch base conflict at ${change.path}.`);
    if (change.contentBase64 === null) finalFiles.delete(change.path);
    else {
      if (typeof change.contentBase64 !== 'string' || change.contentBase64.length > 1_400_000) throw new Error(`Invalid patch file content: ${change.path}`);
      const bytes = Buffer.from(change.contentBase64, 'base64');
      if (bytes.toString('base64') !== change.contentBase64) throw new Error(`Invalid base64 patch content: ${change.path}`);
      finalFiles.set(change.path, sha256(bytes));
    }
  }
  if (seen.size !== declared.size || [...declared].some((path) => !seen.has(path))) throw new Error('Patch change list does not match the changed file list.');
  const finalRecord = [...finalFiles.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, digest]) => `${path}\0${digest}`).join('\n');
  const actualArtifactDigest = sha256(finalRecord);
  if (actualArtifactDigest !== input.artifactDigest) throw new Error('Patch content does not match the signed artifact digest.');
  return actualArtifactDigest;
}
