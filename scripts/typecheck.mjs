import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const sourceRoots = ['apps', 'packages', 'services', 'scripts'];
const ignored = new Set(['node_modules', 'dist', 'coverage']);

async function hasTypeScript(path) {
  let entries;
  try { entries = await readdir(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  for (const entry of entries) {
    if (entry.isDirectory() && !ignored.has(entry.name)) {
      if (await hasTypeScript(join(path, entry.name))) return true;
    } else if (entry.isFile() && ['.ts', '.tsx', '.mts', '.cts'].includes(extname(entry.name))) {
      return true;
    }
  }
  return false;
}

async function findTsconfigs(path) {
  let entries;
  try { entries = await readdir(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const configs = [];
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name)) configs.push(...await findTsconfigs(child));
    else if (entry.isFile() && entry.name === 'tsconfig.json') configs.push(child);
  }
  return configs;
}

const roots = [];
for (const root of sourceRoots) if (await hasTypeScript(root)) roots.push(root);
if (roots.length === 0) {
  console.log('Typecheck not applicable: no TypeScript sources exist in the M00 foundation.');
  process.exit(0);
}

const configs = (await Promise.all(roots.map(findTsconfigs))).flat().sort();
if (configs.length === 0) {
  console.error(`TypeScript sources exist but no tsconfig.json was found under ${roots.join(', ')}.`);
  process.exit(2);
}
for (const config of configs) {
  const result = spawnSync('pnpm', ['exec', 'tsc', '--noEmit', '--project', config], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) {
    console.error(`Typecheck could not start: ${result.error.message}`);
    process.exit(2);
  }
  if (result.status !== 0) process.exit(result.status ?? 2);
}
