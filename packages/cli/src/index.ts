#!/usr/bin/env node

import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { buildSnapshot } from './snapshot.js';
import { applyStagedRelease, stageApprovedRelease, type ApprovedPatchChange } from './safe-pull.js';
import type { SignedRelease } from '@agentseal/policy';

interface CliConfig {
  version: 1;
  apiUrl: string;
  sessionToken: string;
  tenantId: string;
  project?: { id: string; root: string; syncToken: string };
}

function configPath(): string {
  const base = process.env.AGENTSEAL_HOME ?? (process.platform === 'win32'
    ? join(process.env.APPDATA ?? homedir(), 'AgentSeal')
    : join(homedir(), '.config', 'agentseal'));
  return join(base, 'config.json');
}

function validateApiUrl(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error('API URL must be an absolute HTTP or HTTPS URL.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (!['http:', 'https:'].includes(url.protocol) || (!loopback && url.protocol !== 'https:')) {
    throw new Error('Remote API connections must use HTTPS.');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('API URL must not contain credentials, query parameters, a fragment, or a path.');
  }
  return url.origin;
}

async function apiRequest<T>(apiUrl: string, path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(new URL(path, `${apiUrl}/`), { ...options, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('AgentSeal API is unreachable. Check the URL and network, then retry.');
  }
  if (!response.ok) {
    let message = `AgentSeal API request failed (${response.status}).`;
    try {
      const payload = await response.json() as { error?: { message?: string } };
      if (payload.error?.message) message = payload.error.message;
    } catch { /* Keep the safe status-only error. */ }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

async function saveConfig(config: CliConfig): Promise<void> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') await chmod(temporary, 0o600);
    await rename(temporary, path);
    if (process.platform !== 'win32') await chmod(path, 0o600);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function loadConfig(): Promise<CliConfig> {
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(configPath(), 'utf8')); }
  catch { throw new Error('Not signed in. Run `agentseal login` first.'); }
  if (!parsed || typeof parsed !== 'object') throw new Error('AgentSeal CLI configuration is invalid. Run `agentseal login` again.');
  const config = parsed as CliConfig;
  if (config.version !== 1 || typeof config.apiUrl !== 'string' || typeof config.sessionToken !== 'string' || typeof config.tenantId !== 'string') {
    throw new Error('AgentSeal CLI configuration is invalid. Run `agentseal login` again.');
  }
  return config;
}

function options(args: string[]): Map<string, string> {
  const parsed = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key?.startsWith('--') || !args[index + 1] || args[index + 1]!.startsWith('--')) throw new Error(`Invalid option near ${key ?? 'end of command'}.`);
    parsed.set(key.slice(2), args[index + 1]!);
    index += 1;
  }
  return parsed;
}

async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: stdin, output: stdout });
  try { return (await terminal.question(question)).trim(); }
  finally { terminal.close(); }
}

async function login(args: string[]): Promise<void> {
  const flags = options(args);
  const apiUrl = validateApiUrl(flags.get('api-url') ?? process.env.AGENTSEAL_API_URL ?? 'http://127.0.0.1:3000');
  let email = '';
  let password = '';
  if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
    email = await ask('Email: ');
    stdout.write('Password: ');
    stdin.setRawMode(true);
    stdin.resume();
    try {
      password = await new Promise<string>((resolvePassword, rejectPassword) => {
        let value = '';
        const onData = (chunk: Buffer) => {
          for (const byte of chunk) {
            if (byte === 3) { cleanup(); rejectPassword(new Error('Login cancelled.')); return; }
            if (byte === 13 || byte === 10) { stdout.write('\n'); cleanup(); resolvePassword(value); return; }
            if (byte === 8 || byte === 127) value = value.slice(0, -1);
            else if (byte >= 32) value += String.fromCharCode(byte);
          }
        };
        const cleanup = () => stdin.off('data', onData);
        stdin.on('data', onData);
      });
    } finally { stdin.setRawMode(false); }
  } else {
    stdout.write('Email: Password: ');
    const terminal = createInterface({ input: stdin, crlfDelay: Infinity });
    const lines: string[] = [];
    try {
      for await (const line of terminal) {
        lines.push(line);
        if (lines.length === 2) break;
      }
    } finally { terminal.close(); }
    email = lines[0]?.trim() ?? '';
    password = lines[1]?.trim() ?? '';
  }
  if (!email || !password) throw new Error('Email and password are required.');
  const auth = await apiRequest<{ sessionToken: string; memberships: Array<{ tenant_id: string; tenant_name: string }> }>(apiUrl, 'v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const requestedTenant = flags.get('tenant-id');
  let membership = auth.memberships.find((item) => item.tenant_id === requestedTenant);
  if (requestedTenant && !membership) throw new Error('The requested organization is not a signed-in membership.');
  if (!membership && auth.memberships.length === 1) membership = auth.memberships[0];
  if (!membership && auth.memberships.length > 1) {
    console.log('Choose an organization:');
    auth.memberships.forEach((item, index) => console.log(`${index + 1}. ${item.tenant_name}`));
    const selected = Number(await ask('Organization number: '));
    membership = auth.memberships[selected - 1];
  }
  if (!membership) throw new Error('The account has no selectable organization membership.');
  await saveConfig({ version: 1, apiUrl, sessionToken: auth.sessionToken, tenantId: membership.tenant_id });
  console.log(`Signed in to ${membership.tenant_name}.`);
}

function authHeaders(config: CliConfig): Record<string, string> {
  return { authorization: `Bearer ${config.sessionToken}`, 'x-tenant-id': config.tenantId, 'content-type': 'application/json' };
}

async function connect(args: string[]): Promise<void> {
  const flags = options(args);
  const projectId = flags.get('project');
  const localPath = flags.get('path');
  if (!projectId || !localPath || !/^[0-9a-f-]{36}$/i.test(projectId)) throw new Error('Usage: agentseal connect --project <project-id> --path <directory>.');
  const config = await loadConfig();
  const baseDirectory = process.env.npm_package_name === '@agentseal/cli' && process.env.INIT_CWD
    ? resolve(process.env.INIT_CWD)
    : process.cwd();
  const absoluteRoot = resolve(baseDirectory, localPath);
  const info = await stat(absoluteRoot);
  if (!info.isDirectory()) throw new Error('The selected project path must be a directory.');
  const pairing = await apiRequest<{ token: string }>(config.apiUrl, `v1/projects/${projectId}/pairings`, {
    method: 'POST', headers: authHeaders(config), body: '{}',
  });
  const claimed = await apiRequest<{ projectId: string; syncToken: string }>(config.apiUrl, 'v1/project-pairings/claim', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: pairing.token }),
  });
  if (claimed.projectId !== projectId) throw new Error('Pairing returned a different project. Connection was not saved.');
  await saveConfig({ ...config, project: { id: projectId, root: absoluteRoot, syncToken: claimed.syncToken } });
  console.log(`Project connected: ${projectId}`);
  console.log(`Local directory: ${absoluteRoot}`);
}

async function push(): Promise<void> {
  const config = await loadConfig();
  if (!config.project) throw new Error('No project is connected. Run `agentseal connect` first.');
  const snapshot = await buildSnapshot(config.project.root);
  const response = await apiRequest<{ snapshot: { id: string; digest: string }; duplicate: boolean }>(config.apiUrl, `v1/projects/${config.project.id}/snapshots`, {
    method: 'POST', headers: { authorization: `Bearer ${config.project.syncToken}`, 'content-type': 'application/json' }, body: JSON.stringify(snapshot),
  });
  console.log(`${response.duplicate ? 'Snapshot already present' : 'Snapshot uploaded'}: ${response.snapshot.id}`);
  console.log(`Digest: ${response.snapshot.digest}`);
  console.log(`Included ${snapshot.manifest.files.length} files; excluded ${snapshot.manifest.exclusions.length} paths.`);
}

async function status(): Promise<void> {
  const config = await loadConfig();
  if (!config.project) throw new Error('No project is connected. Run `agentseal connect` first.');
  const response = await apiRequest<{ snapshots: Array<{ id: string; digest: string; created_at: string }> }>(config.apiUrl, `v1/projects/${config.project.id}/snapshots`, {
    headers: { authorization: `Bearer ${config.project.syncToken}` },
  });
  console.log(`Project: ${config.project.id}`);
  console.log(`Local directory: ${config.project.root}`);
  if (response.snapshots.length === 0) console.log('No snapshot has been pushed.');
  else {
    const latest = response.snapshots[0]!;
    console.log(`Latest snapshot: ${latest.id}`);
    console.log(`Digest: ${latest.digest}`);
    console.log(`Created: ${latest.created_at}`);
  }
}

function releasePublicKey(): string {
  const value = process.env.AGENTSEAL_RELEASE_PUBLIC_KEY;
  if (!value) throw new Error('Set AGENTSEAL_RELEASE_PUBLIC_KEY to the trusted AgentSeal Ed25519 public key before pulling a release.');
  return value.replaceAll('\\n', '\n');
}

async function pull(args: string[]): Promise<void> {
  if (args.length !== 2 || args[0] !== '--task') throw new Error('Usage: agentseal pull --task <task-id>.');
  const config = await loadConfig();
  if (!config.project) throw new Error('No project is connected. Run `agentseal connect` first.');
  const record = await apiRequest<{ release: SignedRelease; changes: ApprovedPatchChange[] }>(config.apiUrl, `v1/tasks/${args[1]}/release`, { headers: authHeaders(config) });
  const staged = await stageApprovedRelease({ root: config.project.root, stagingRoot: join(dirname(configPath()), 'staged-releases'), tenantId: config.tenantId, release: record.release, changes: record.changes, publicKeyPem: releasePublicKey() });
  console.log(`Verified and staged ${staged.stagedFiles} file changes for task ${staged.taskId}.`);
  console.log('No project files were modified. Review the change, then run `agentseal apply --task <task-id>`.');
}

async function apply(args: string[]): Promise<void> {
  if (args.length !== 2 || args[0] !== '--task') throw new Error('Usage: agentseal apply --task <task-id>.');
  const config = await loadConfig();
  if (!config.project) throw new Error('No project is connected. Run `agentseal connect` first.');
  const applied = await applyStagedRelease({ root: config.project.root, stagingRoot: join(dirname(configPath()), 'staged-releases'), taskId: args[1]!, tenantId: config.tenantId, publicKeyPem: releasePublicKey() });
  console.log(`Applied ${applied.appliedFiles} verified file changes for task ${applied.taskId}.`);
  console.log(`Release digest: ${applied.releaseDigest}`);
  try {
    await acknowledgePull(config, applied.taskId, applied.releaseDigest);
    console.log('Pull acknowledged; dependent work is unlocked.');
  } catch {
    console.error('Files were applied, but the API acknowledgement failed. Retry with `agentseal ack --task ' + applied.taskId + ' --digest ' + applied.releaseDigest + '`.');
    process.exitCode = 1;
  }
}

async function acknowledgePull(config: CliConfig, taskId: string, releaseDigest: string): Promise<void> {
  await apiRequest(config.apiUrl, `v1/tasks/${taskId}/pull-ack`, { method: 'POST', headers: authHeaders(config), body: JSON.stringify({ releaseDigest }) });
}

async function ack(args: string[]): Promise<void> {
  if (args.length !== 4 || args[0] !== '--task' || args[2] !== '--digest' || !/^[a-f0-9]{64}$/.test(args[3]!)) throw new Error('Usage: agentseal ack --task <task-id> --digest <release-digest>.');
  const config = await loadConfig();
  await acknowledgePull(config, args[1]!, args[3]!);
  console.log(`Pull acknowledgement confirmed for task ${args[1]}.`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'login') return login(args);
  if (command === 'connect') return connect(args);
  if (command === 'push' && args.length === 0) return push();
  if (command === 'status' && args.length === 0) return status();
  if (command === 'pull') return pull(args);
  if (command === 'apply') return apply(args);
  if (command === 'ack') return ack(args);
  console.error('Usage: agentseal <login|connect|push|status|pull|apply|ack> [options]');
  process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'AgentSeal CLI command failed.');
  process.exitCode = 1;
});
