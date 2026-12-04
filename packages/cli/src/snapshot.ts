import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export interface SnapshotManifest {
  version: 1;
  files: Array<{ path: string; size: number; sha256: string }>;
  exclusions: Array<{ path: string; reason: string }>;
  excludedPatterns: string[];
}
export interface SnapshotBuildResult {
  manifest: SnapshotManifest;
  files: Array<{ path: string; contentBase64: string }>;
  digest: string;
}

export const snapshotExcludedPatterns = [
  '.git/**', 'node_modules/**', '.next/**', 'dist/**', 'coverage/**', '.turbo/**', '.ssh/**',
  '.env and .env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.p8', '*.jks',
  'id_rsa', 'id_ed25519', 'id_ecdsa',
] as const;
const excludedDirectories = new Set(['.git', 'node_modules', '.next', 'dist', 'coverage', '.turbo', '.ssh']);
const privateKeyNames = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa']);
const maxFiles = 500;
const maxFileBytes = 1_000_000;
const maxSnapshotBytes = 10_000_000;
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const safeRelative = (path: string) => !isAbsolute(path) && path !== '' && !path.includes('\\') && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

export function canonicalSnapshotJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalSnapshotJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalSnapshotJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function buildSnapshot(rootInput: string): Promise<SnapshotBuildResult> {
  const root = resolve(rootInput);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Selected project root must be a real directory.');
  const rootReal = await realpath(root);
  const manifestFiles: SnapshotManifest['files'] = [];
  const exclusions: SnapshotManifest['exclusions'] = [];
  const files: SnapshotBuildResult['files'] = [];
  let totalBytes = 0;

  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const relativePath = relative(root, absolute).split(sep).join('/');
      if (!safeRelative(relativePath)) throw new Error(`Unsafe project path: ${relativePath}`);
      if (excludedDirectories.has(entry.name)) {
        exclusions.push({ path: relativePath, reason: 'excluded-directory' });
        continue;
      }
      if (entry.isSymbolicLink()) {
        const target = await realpath(absolute);
        const escaped = relative(rootReal, target);
        if (escaped === '..' || escaped.startsWith(`..${sep}`) || isAbsolute(escaped)) {
          throw new Error(`Symlink escapes the selected project root: ${relativePath}`);
        }
        exclusions.push({ path: relativePath, reason: 'symlink-not-uploaded' });
        continue;
      }
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Unsupported special file in project: ${relativePath}`);
      if (/^\.env(?:\..*)?$/i.test(entry.name) || privateKeyNames.has(entry.name.toLowerCase()) || /\.(?:pem|key|p12|pfx|p8|jks)$/i.test(entry.name)) {
        exclusions.push({ path: relativePath, reason: 'credential-or-private-key' });
        continue;
      }
      const info = await lstat(absolute);
      if (info.size > maxFileBytes) throw new Error(`File exceeds the per-file snapshot limit: ${relativePath}`);
      if (manifestFiles.length >= maxFiles) throw new Error('Project exceeds the 500-file snapshot limit.');
      totalBytes += info.size;
      if (totalBytes > maxSnapshotBytes) throw new Error('Project exceeds the 10 MB snapshot limit.');
      const content = await readFile(absolute);
      manifestFiles.push({ path: relativePath, size: content.length, sha256: sha256(content) });
      files.push({ path: relativePath, contentBase64: content.toString('base64') });
    }
  }
  await walk(root);
  const manifest: SnapshotManifest = {
    version: 1,
    files: manifestFiles,
    exclusions,
    excludedPatterns: [...snapshotExcludedPatterns],
  };
  const digest = sha256(canonicalSnapshotJson(manifest));
  return { manifest, files, digest };
}

export function validateManifestPath(path: string): boolean {
  return safeRelative(path) && !path.split('/').some((part) => excludedDirectories.has(part));
}
