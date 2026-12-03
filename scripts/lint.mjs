import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const roots = ['apps', 'scripts', 'tests', 'fixtures'];
const checkedExtensions = new Set(['.js', '.mjs', '.cjs']);
const skippedDirectories = new Set(['node_modules', '.next', '.next-m05', 'dist', 'coverage', '.turbo']);

async function collectJavaScript(path) {
  let entries;
  try { entries = await readdir(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const files = [];
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory() && !skippedDirectories.has(entry.name) && !entry.name.startsWith('.next-')) files.push(...await collectJavaScript(child));
    else if (entry.isFile() && checkedExtensions.has(extname(entry.name))) files.push(child);
  }
  return files;
}

const files = (await Promise.all(roots.map(collectJavaScript))).flat().sort();
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const scan = spawnSync(process.execPath, ['scripts/secret-scan.mjs', '.'], { stdio: 'inherit' });
if (scan.error) throw scan.error;
process.exit(scan.status ?? 2);
