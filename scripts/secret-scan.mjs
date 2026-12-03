import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const skippedDirectories = new Set(['.git', 'node_modules', '.pnpm-store', 'coverage', 'dist', '.next', '.next-m05']);
const detectors = [
  { name: 'private-key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'credential-assignment', pattern: /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?([A-Za-z0-9_+/=-]{16,})/gi },
];

async function collectFiles(target) {
  const info = await stat(target);
  if (!info.isDirectory()) return [target];

  const files = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory() && (skippedDirectories.has(entry.name) || entry.name.startsWith('.next-'))) continue;
    files.push(...await collectFiles(join(target, entry.name)));
  }
  return files;
}

export async function scanPaths(targets) {
  const findings = [];
  for (const target of targets) {
    for (const file of await collectFiles(resolve(target))) {
      if (extname(file).toLowerCase() === '.map') continue;
      const content = await readFile(file);
      if (content.includes(0)) continue;
      const text = content.toString('utf8');
      for (const detector of detectors) {
        detector.pattern.lastIndex = 0;
        for (const match of text.matchAll(detector.pattern)) {
          const line = text.slice(0, match.index).split('\n').length;
          findings.push({ file, line, detector: detector.name });
        }
      }
    }
  }
  return findings;
}

async function main() {
  const targets = process.argv.slice(2);
  const findings = await scanPaths(targets.length ? targets : ['.']);
  if (findings.length) {
    for (const finding of findings) {
      console.error(`${finding.file}:${finding.line}: possible ${finding.detector}`);
    }
    return 1;
  }
  console.log(`Secret scan passed (${targets.length ? targets.join(', ') : 'project root'}).`);
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error(`Secret scan could not complete: ${error.message}`);
  process.exitCode = 2;
});
