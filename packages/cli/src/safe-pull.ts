import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { planSafePull, verifyRelease, type SignedRelease } from '@agentseal/policy';
import { buildSnapshot, validateManifestPath } from './snapshot.js';

export interface ApprovedPatchChange {
  path: string;
  currentDigest: string | null;
  contentBase64: string | null;
}
interface StagedPatch { schema: 'agentseal.staged-patch.v1'; tenantId: string; release: SignedRelease; changes: ApprovedPatchChange[] }
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const credentialPattern = /^\.env(?:\..*)?$|\.(?:pem|key|p12|pfx|p8|jks)$/i;
const privateKeyNames = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa']);

function safePatchPath(path: string): boolean {
  return validateManifestPath(path) && !path.includes('\\') && !path.split('/').some((part) => credentialPattern.test(part) || privateKeyNames.has(part.toLowerCase()));
}

function artifactDigest(files: Map<string, string>): string {
  const record = [...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, hash]) => `${path}\0${hash}`).join('\n');
  return sha256(record);
}

async function assertNoSymlinkPath(root: string, filePath: string): Promise<string> {
  const target = resolve(root, ...filePath.split('/'));
  const rootPrefix = `${resolve(root)}${sep}`;
  if (!target.startsWith(rootPrefix)) throw new Error(`Unsafe release path: ${filePath}`);
  const parts = filePath.split('/');
  let current = resolve(root);
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error(`Symlink conflict at ${filePath}; no files were changed.`);
      if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`A parent path is not a directory: ${filePath}`);
      if (index === parts.length - 1 && !info.isFile()) throw new Error(`Release target is not a regular file: ${filePath}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
  return target;
}

async function readSnapshotMap(root: string): Promise<{ digest: string; files: Map<string, string> }> {
  const snapshot = await buildSnapshot(root);
  return { digest: snapshot.digest, files: new Map(snapshot.manifest.files.map((file) => [file.path, file.sha256])) };
}

function validateChanges(changes: ApprovedPatchChange[]): void {
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > 500) throw new Error('Release must contain between 1 and 500 file changes.');
  const seen = new Set<string>();
  for (const change of changes) {
    if (!change || typeof change.path !== 'string' || !safePatchPath(change.path)) throw new Error(`Unsafe release path: ${change?.path ?? ''}`);
    if (seen.has(change.path)) throw new Error(`Duplicate release path: ${change.path}`);
    seen.add(change.path);
    if (change.currentDigest !== null && !digestPattern.test(change.currentDigest)) throw new Error(`Invalid current file digest: ${change.path}`);
    if (change.contentBase64 !== null) {
      if (typeof change.contentBase64 !== 'string' || change.contentBase64.length > 1_400_000) throw new Error(`Invalid release file content: ${change.path}`);
      const decoded = Buffer.from(change.contentBase64, 'base64');
      if (decoded.toString('base64') !== change.contentBase64) throw new Error(`Invalid base64 release file content: ${change.path}`);
    }
  }
}

function verifyAndPlan(input: { tenantId: string; root: string; release: SignedRelease; changes: ApprovedPatchChange[]; publicKeyPem: string; currentFiles: Map<string, string> }): Map<string, string> {
  let key;
  try { key = createPublicKey(input.publicKeyPem); } catch { throw new Error('The trusted release public key is invalid.'); }
  if (!verifyRelease(input.release, key)) throw new Error('The signed release signature is invalid or has been tampered with.');
  if (input.release.tenantId !== input.tenantId) throw new Error('The signed release belongs to a different tenant.');
  validateChanges(input.changes);
  const policyChanges = input.changes.map((change) => ({
    path: change.path,
    content: change.contentBase64,
    expectedCurrentDigest: change.currentDigest ?? undefined,
    currentDigest: input.currentFiles.get(change.path) ?? null,
  }));
  for (const change of input.changes) if ((input.currentFiles.get(change.path) ?? null) !== change.currentDigest) throw new Error(`Local conflict at ${change.path}; no files were changed.`);
  planSafePull({ approved: true, changes: policyChanges });
  const resultFiles = new Map(input.currentFiles);
  for (const change of input.changes) {
    if (change.contentBase64 === null) resultFiles.delete(change.path);
    else resultFiles.set(change.path, sha256(Buffer.from(change.contentBase64, 'base64')));
  }
  if (artifactDigest(resultFiles) !== input.release.patchDigest) throw new Error('The staged file contents do not match the signed patch digest.');
  return resultFiles;
}

function stagedPath(stagingRoot: string, taskId: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) throw new Error('Task ID is invalid.');
  const directory = resolve(stagingRoot, taskId);
  const relativePath = relative(resolve(stagingRoot), directory);
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new Error('Staging path is invalid.');
  return join(directory, 'release.json');
}

export async function stageApprovedRelease(input: { root: string; stagingRoot: string; tenantId: string; release: SignedRelease; changes: ApprovedPatchChange[]; publicKeyPem: string }): Promise<{ taskId: string; releaseDigest: string; stagedFiles: number }> {
  const root = resolve(input.root);
  const stagingRoot = resolve(input.stagingRoot);
  const relativeStage = relative(root, stagingRoot);
  if (relativeStage === '' || (!relativeStage.startsWith('..') && !isAbsolute(relativeStage))) throw new Error('Staged releases must be stored outside the project root.');
  const state = await readSnapshotMap(root);
  if (state.digest !== input.release.baseDigest) throw new Error('Local project changed since this release was based; no files were changed.');
  verifyAndPlan({ ...input, root, currentFiles: state.files });
  const path = stagedPath(stagingRoot, input.release.taskId);
  const directory = resolve(path, '..');
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  try {
    const rootInfo = await lstat(stagingRoot);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('Staging storage must be a real directory.');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await mkdir(directory, { recursive: false, mode: 0o700 });
  const record: StagedPatch = { schema: 'agentseal.staged-patch.v1', tenantId: input.tenantId, release: input.release, changes: input.changes };
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch (error) { await rm(temporary, { force: true }).catch(() => undefined); throw error; }
  return { taskId: input.release.taskId, releaseDigest: input.release.releaseDigest, stagedFiles: input.changes.length };
}

export async function applyStagedRelease(input: { root: string; stagingRoot: string; taskId: string; tenantId: string; publicKeyPem: string }): Promise<{ taskId: string; releaseDigest: string; appliedFiles: number }> {
  const root = resolve(input.root);
  const path = stagedPath(input.stagingRoot, input.taskId);
  const pathInfo = await lstat(path);
  if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) throw new Error('Staged release is not a regular file.');
  let staged: StagedPatch;
  try { staged = JSON.parse(await readFile(path, 'utf8')) as StagedPatch; } catch { throw new Error('Staged release data is invalid.'); }
  if (staged.schema !== 'agentseal.staged-patch.v1' || staged.tenantId !== input.tenantId || staged.release.taskId !== input.taskId) throw new Error('Staged release scope does not match the current tenant and task.');
  const state = await readSnapshotMap(root);
  if (state.digest !== staged.release.baseDigest) throw new Error('Local project changed after staging; no files were changed.');
  const expectedFiles = verifyAndPlan({ tenantId: input.tenantId, root, release: staged.release, changes: staged.changes, publicKeyPem: input.publicKeyPem, currentFiles: state.files });

  const prepared: Array<{ change: ApprovedPatchChange; target: string; temporary?: string; backup?: string; backupBytes?: Buffer; mode?: number; existed: boolean; installed?: boolean }> = [];
  try {
    for (const change of staged.changes) {
      const target = await assertNoSymlinkPath(root, change.path);
      const current = state.files.get(change.path) ?? null;
      if (current !== change.currentDigest) throw new Error(`Local conflict at ${change.path}; no files were changed.`);
      const item = { change, target, existed: current !== null } as (typeof prepared)[number];
      if (item.existed) { item.mode = (await lstat(target)).mode; item.backupBytes = await readFile(target); }
      if (change.contentBase64 !== null) {
        const directory = resolve(target, '..');
        await mkdir(directory, { recursive: true });
        const bytes = Buffer.from(change.contentBase64, 'base64');
        item.temporary = join(directory, `.agentseal-${input.taskId}-${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(item.temporary, bytes, { flag: 'wx', mode: 0o600 });
        if (item.mode !== undefined) await chmod(item.temporary, item.mode & 0o777);
      }
      prepared.push(item);
    }
    for (const item of prepared) {
      if (item.existed) {
        item.backup = `${item.target}.agentseal-${input.taskId}-${randomBytes(6).toString('hex')}.bak`;
        await rename(item.target, item.backup);
      }
      if (item.temporary) { await rename(item.temporary, item.target); item.installed = true; }
    }
    const after = await readSnapshotMap(root);
    const artifactFiles = new Map(after.files);
    for (const item of prepared) if (item.backup) artifactFiles.delete(relative(root, item.backup).split(sep).join('/'));
    const actualArtifactDigest = artifactDigest(artifactFiles);
    if (actualArtifactDigest !== staged.release.patchDigest) throw new Error(`Applied project digest mismatch (expected ${staged.release.patchDigest}, got ${actualArtifactDigest}).`);
    if ([...expectedFiles].some(([file, hash]) => artifactFiles.get(file) !== hash) || artifactFiles.size !== expectedFiles.size) throw new Error('Applied file manifest differs from the signed artifact.');
    for (const item of prepared) if (item.backup) await rm(item.backup, { force: true });
    return { taskId: input.taskId, releaseDigest: staged.release.releaseDigest, appliedFiles: staged.changes.length };
  } catch (error) {
    for (const item of [...prepared].reverse()) {
      if (item.temporary) await rm(item.temporary, { force: true }).catch(() => undefined);
      if (item.installed) await rm(item.target, { force: true }).catch(() => undefined);
      if (item.backup) {
        try { await rename(item.backup, item.target); }
        catch { if (item.backupBytes) { await writeFile(item.target, item.backupBytes, { mode: item.mode === undefined ? 0o600 : item.mode & 0o777 }).catch(() => undefined); } }
      }
    }
    for (const item of prepared) if (item.temporary) await rm(item.temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
