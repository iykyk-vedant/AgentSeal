import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { TaskRunner, RunnerResult, RunnerSnapshot } from './runner.js';
import type { RunnerPatchChange } from './patch.js';
import { createRecorder, MAX_SIGNED_BATCH_EVENTS, type EncryptedEvidenceVault, type SignedEvidenceBatch } from '@agentseal/recorder';
import { buildAuditRulePlan, parseAuditdRecords } from '@agentseal/recorder/auditd';
import type { RecorderLifecycle } from './runner.js';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const HOURLY_VM_USD = 0.06701142;
const HOURLY_IP_USD = 0.005;
const DISK_GIB_MONTHLY_USD = 0.04;
const EGRESS_GIB_USD = 0.23;
const MONTH_HOURS = 730;
const PROJECT_ID = 'basebugbunty';
const VM_TAG = 'agentseal-m05-live';
const FREE_MODEL = 'opencode/deepseek-v4.1-flash-free';
const OPENCODE_SERVER_PORT = 49375;
const TASK_CGROUP = '/system.slice/agentseal-m05-task.service';

export type GcpRunnerConfig = {
  projectId: string;
  zone: string;
  machineType: 'e2-standard-2';
  vcpu: 2;
  memoryGiB: 8;
  diskSizeGiB: 20;
  diskType: 'pd-standard';
  imageFamily: 'ubuntu-2404-lts-amd64';
  imageProject: 'ubuntu-os-cloud';
  maximumRuntimeMinutes: number;
  maximumCostUsd: number;
  attachServiceAccount: false;
};

type Rule = {
  name: string;
  network: string;
  direction: 'INGRESS' | 'EGRESS';
  priority: number;
  action: 'ALLOW' | 'DENY';
  sourceRanges?: string[];
  destinationRanges?: string[];
  targetTags: string[];
  allowed: Array<{ protocol: string; ports?: string[] }>;
  denied: Array<{ protocol: string; ports?: string[] }>;
};

const isIpV4 = (value: string) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every((part) => Number(part) <= 255);
function isPublicIpV4(value: string): boolean {
  if (!isIpV4(value)) return false;
  const [a, b, c] = value.split('.').map(Number) as [number, number, number, number];
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || a === 100 && b! >= 64 && b! <= 127
    || a === 169 && b === 254
    || a === 172 && b! >= 16 && b! <= 31
    || a === 192 && (b === 0 || b === 168)
    || a === 198 && (b === 18 || b === 19 || b === 51)
    || a === 203 && b === 0 && c === 113);
}
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export function validateRunnerConfiguration(input: { projectId?: string; zone?: string; maximumRuntimeMinutes?: number; maximumCostUsd?: number }): GcpRunnerConfig {
  const projectId = input.projectId ?? process.env.AGENTSEAL_GCP_PROJECT ?? PROJECT_ID;
  const zone = input.zone ?? process.env.AGENTSEAL_GCP_ZONE ?? 'us-central1-a';
  const maximumRuntimeMinutes = input.maximumRuntimeMinutes ?? 75;
  const maximumCostUsd = input.maximumCostUsd ?? 2;
  if (projectId !== PROJECT_ID) throw new Error('The GCP runner is restricted to the owner-authorized project.');
  if (!/^us-central1-[a-f]$/.test(zone)) throw new Error('The GCP runner is restricted to an authorized us-central1 zone.');
  if (!Number.isSafeInteger(maximumRuntimeMinutes) || maximumRuntimeMinutes < 3 || maximumRuntimeMinutes > 75) throw new Error('The GCP smoke runtime must be between 3 and 75 minutes.');
  if (!Number.isFinite(maximumCostUsd) || maximumCostUsd <= 0 || maximumCostUsd > 2) throw new Error('The GCP runner spend limit cannot exceed the owner-authorized $2 cap.');
  return {
    projectId, zone, machineType: 'e2-standard-2', vcpu: 2, memoryGiB: 8, diskSizeGiB: 20,
    diskType: 'pd-standard', imageFamily: 'ubuntu-2404-lts-amd64', imageProject: 'ubuntu-os-cloud',
    maximumRuntimeMinutes, maximumCostUsd, attachServiceAccount: false,
  };
}

export function estimateGcpSmokeCost(config: GcpRunnerConfig, runtimeMinutes: number, egressGiB: number): number {
  if (!Number.isFinite(runtimeMinutes) || runtimeMinutes < 0 || runtimeMinutes > 120) throw new Error('The VM runtime would exceed the authorized two-hour limit.');
  if (!Number.isFinite(egressGiB) || egressGiB < 0 || egressGiB > 1) throw new Error('The VM egress allowance would exceed the authorized cost estimate.');
  const hours = runtimeMinutes / 60;
  const estimate = hours * (HOURLY_VM_USD + HOURLY_IP_USD)
    + (config.diskSizeGiB * DISK_GIB_MONTHLY_USD * hours / MONTH_HOURS)
    + (egressGiB * EGRESS_GIB_USD);
  if (estimate > config.maximumCostUsd) throw new Error('The estimated GCP run exceeds the authorized spend cap.');
  return Number(estimate.toFixed(4));
}

export function parseAuditdConfiguration(source: string): { maxLogFileMiB: number; numLogs: number; maxLogFileAction: string } {
  const values = new Map<string, string>();
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*(max_log_file|num_logs|max_log_file_action)\s*=\s*([^\s#]+)/i);
    if (match) values.set(match[1]!.toLowerCase(), match[2]!.toUpperCase());
  }
  const maxLogFileMiB = Number(values.get('max_log_file'));
  const numLogs = Number(values.get('num_logs'));
  const maxLogFileAction = values.get('max_log_file_action') ?? '';
  if (!Number.isSafeInteger(maxLogFileMiB) || !Number.isSafeInteger(numLogs) || maxLogFileMiB < 8 || numLogs < 3
    || maxLogFileMiB * numLogs < 20 || maxLogFileAction !== 'ROTATE') throw new Error('Linux Audit log rotation/retention is insufficient for the bounded task.');
  return { maxLogFileMiB, numLogs, maxLogFileAction };
}

export function parseAuditctlStatus(source: string): { enabled: number; lost: number } {
  const enabled = Number(source.match(/^enabled\s+(\d+)\s*$/m)?.[1]);
  const lost = Number(source.match(/^lost\s+(\d+)\s*$/m)?.[1]);
  if (!Number.isSafeInteger(enabled) || enabled < 1 || !Number.isSafeInteger(lost) || lost < 0
    || !/^enabled\s+\d+\s*$/m.test(source) || !/^lost\s+\d+\s*$/m.test(source)) throw new Error('Linux Audit status is missing enabled or lost counters.');
  return { enabled, lost };
}

export function inspectRawAuditExport(raw: string, exitCode: number, lostBefore: number, lostAfter: number): {
  byteSize: number; lineCount: number; lostBefore: number; lostAfter: number; failure: string | null;
} {
  const byteSize = Buffer.byteLength(raw);
  const lineCount = raw.split(/\r?\n/).filter(Boolean).length;
  const failure = lostBefore !== 0 || lostAfter !== 0
    ? `Linux Audit lost ${lostAfter} event${lostAfter === 1 ? '' : 's'} during the task; recorder coverage is incomplete.`
    : byteSize === 0 ? `Linux Audit evidence is empty (ausearch exit ${exitCode}).`
      : byteSize > 10 * MiB ? `Linux Audit evidence exceeds 10 MiB (${byteSize} bytes).`
        : exitCode !== 0 ? `Linux Audit evidence export failed (ausearch exit ${exitCode}).` : null;
  return { byteSize, lineCount, lostBefore, lostAfter, failure };
}

export function buildAuditExportScript(ruleKey: string): string {
  if (!/^agentseal-[a-f0-9]{12}$/.test(ruleKey)) throw new Error('The Linux Audit export rule key is invalid.');
  const rawPath = '/opt/agentseal/evidence/ausearch.raw';
  const exitPath = '/opt/agentseal/evidence/ausearch.exitcode';
  return [
    'set +e',
    `ausearch --input-logs --key '${ruleKey}' --raw > '${rawPath}'`,
    'status=$?',
    `printf '%s\\n' "$status" > '${exitPath}'`,
    `chown "$SUDO_USER" '${rawPath}' '${exitPath}'`,
    `chmod 0600 '${rawPath}' '${exitPath}'`,
    'exit 0',
  ].join('\n');
}

export function buildAuditRuleBatchCommand(rules: string[][]): { command: string[]; installedCount: number } {
  if (!rules.length || rules.some((rule) => rule[0] !== '-a' && rule[0] !== '-d')) throw new Error('Linux Audit rule batch is invalid.');
  const lines = rules.map((rule) => `auditctl ${rule.map((part) => `'${part.replaceAll("'", "'\\''")}'`).join(' ')}`);
  const script = `set +e\ninstalled=0\n${lines.map((line, index) => `if ${line}; then installed=$((installed+1)); else echo "AGENTSEAL_AUDIT_RULE_FAILED:${index}" >&2; printf 'AGENTSEAL_AUDIT_RULES_INSTALLED:%s\\n' "$installed"; exit 1; fi`).join('\n')}\nprintf 'AGENTSEAL_AUDIT_RULES_INSTALLED:%s\\n' "$installed"`;
  return { command: ['sudo', 'bash', '-lc', script], installedCount: rules.length };
}

export function parseInstalledAuditRuleCount(stdout: string, ruleCount: number, stderr = ''): number {
  const count = Number(stdout.match(/AGENTSEAL_AUDIT_RULES_INSTALLED:(\d+)/)?.[1]);
  if (!Number.isSafeInteger(count) || count < 0 || count > ruleCount) {
    const diagnostic = stderr.trim();
    throw new Error(diagnostic ? `Linux Audit rule batch failed before reporting installed rules: ${diagnostic.slice(-1000)}` : 'Linux Audit rule batch returned an invalid installed-rule count and empty stderr.');
  }
  return count;
}

export function validateStagedFilePath(input: string): string {
  if (!input || input.length > 512 || input.includes('\0') || input.includes('\\') || input.startsWith('/')) throw new Error('Unsafe staged path.');
  const parts = input.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Unsafe staged path.');
  if (parts.some((part) => ['.git', 'node_modules', '.next', '.ssh', 'dist', 'coverage', '.turbo'].includes(part))) throw new Error('Excluded staged path.');
  if (/(^|\/)\.env(?:\..*)?$/i.test(input) || /(^|\/)(?:id_rsa|id_ed25519|id_ecdsa)(?:\.pub)?$/i.test(input) || /\.(?:pem|key|p12|pfx|p8|jks)$/i.test(input)) throw new Error('Protected credential path.');
  if (input === 'run' || input.startsWith('run/') || input.includes('docker.sock')) throw new Error('Protected host path.');
  return input;
}

export function buildAgentSandboxArgs(input: { opencodePath: string; workDirectory: string; homeDirectory: string; model: string; promptFile: string }): string[] {
  if (input.opencodePath !== '/usr/local/bin/opencode' || input.workDirectory !== '/opt/agentseal/workspace' || input.promptFile !== '/opt/agentseal/prompt.txt') throw new Error('The sandbox received an unexpected host path.');
  if (!/^opencode\/[A-Za-z0-9._-]+$/.test(input.model)) throw new Error('The sandbox received an unsupported provider model identifier.');
  const command = [
    'set -eu',
    'server_password=$(/usr/bin/head -c 32 /dev/urandom | /usr/bin/base64 -w0)',
    `OPENCODE_PASSWORD="$server_password" /usr/local/bin/opencode serve --hostname 127.0.0.1 --port ${OPENCODE_SERVER_PORT} >/tmp/opencode-server.log 2>&1 &`,
    'server_pid=$!',
    `trap 'kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true' EXIT`,
    'ready=0',
    `for attempt in $(seq 1 40); do if /usr/bin/curl --fail --silent --user "opencode:$server_password" http://127.0.0.1:${OPENCODE_SERVER_PORT}/api/info >/dev/null; then ready=1; break; fi; sleep 0.25; done`,
    'if [ "$ready" -ne 1 ]; then /usr/bin/sed -E "s/(server password ).*/\\1[redacted]/" /tmp/opencode-server.log >&2; exit 1; fi',
    'set +e',
    `OPENCODE_PASSWORD="$server_password" /usr/local/bin/opencode --server http://127.0.0.1:${OPENCODE_SERVER_PORT} run --format json --auto --model '${input.model}' "$(cat /tmp/agentseal-prompt.txt)"`,
    'run_code=$?',
    'set -e',
    'kill "$server_pid" 2>/dev/null || true',
    'wait "$server_pid" 2>/dev/null || true',
    'trap - EXIT',
    '/usr/bin/sed -E "s/(server password ).*/\\1[redacted]/" /tmp/opencode-server.log >&2',
    'exit "$run_code"',
  ].join('\n');
  return [
    '--die-with-parent', '--new-session', '--clearenv', '--uid', '0', '--gid', '0',
    '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--share-net',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64', '--ro-bind', '/usr/local', '/usr/local', '--ro-bind', '/opt/node', '/opt/node',
    '--dir', '/etc', '--dir', '/etc/ssl', '--dir', '/etc/ssl/certs',
    '--ro-bind', '/opt/agentseal/sandbox-passwd', '/etc/passwd',
    '--ro-bind', '/opt/agentseal/sandbox-group', '/etc/group',
    '--ro-bind', '/etc/nsswitch.conf', '/etc/nsswitch.conf',
    '--ro-bind', '/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/certs/ca-certificates.crt',
    '--ro-bind', '/opt/agentseal/provider-hosts', '/etc/hosts',
    '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev',
    '--ro-bind', input.promptFile, '/tmp/agentseal-prompt.txt',
    '--bind', input.workDirectory, '/workspace', '--chdir', '/workspace',
    '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
    '--setenv', 'PYTHONPATH', '/workspace', '--setenv', 'PYTHONDONTWRITEBYTECODE', '1', '--setenv', 'OPENCODE_DISABLE_FREE_MODELS', '0',
    '--', '/usr/bin/bash', '-lc', command,
  ];
}

export function buildSandboxIdentityFiles(): { passwd: string; group: string } {
  return {
    passwd: 'root:x:0:0:root:/root:/usr/sbin/nologin\nagentseal:x:10001:10001:AgentSeal:/tmp:/usr/sbin/nologin\n',
    group: 'root:x:0:\nagentseal:x:10001:\n',
  };
}

export function buildEgressFirewallPlan(input: { projectId: string; network: string; vmTag: string; providerIps: string[] }): Rule[] {
  if (input.projectId !== PROJECT_ID || input.vmTag !== VM_TAG || input.network !== 'default') throw new Error('Firewall scope does not match the authorized disposable runner.');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  return [...buildIngressFirewallRules(input, suffix), ...buildEgressFirewallRules(input, suffix)];
}

function validateFirewallScope(input: { projectId: string; network: string; vmTag: string }): void {
  if (input.projectId !== PROJECT_ID || input.vmTag !== VM_TAG || input.network !== 'default') throw new Error('Firewall scope does not match the authorized disposable runner.');
}

export function buildIngressFirewallRules(input: { projectId: string; network: string; vmTag: string }, suffix = randomUUID().replaceAll('-', '').slice(0, 8)): Rule[] {
  validateFirewallScope(input);
  return [
    { name: `agentseal-m05-${suffix}-iap-allow`, network: input.network, direction: 'INGRESS', priority: 800, action: 'ALLOW', sourceRanges: ['35.235.240.0/20'], targetTags: [input.vmTag], allowed: [{ protocol: 'tcp', ports: ['22'] }], denied: [] },
    { name: `agentseal-m05-${suffix}-ssh-deny`, network: input.network, direction: 'INGRESS', priority: 900, action: 'DENY', sourceRanges: ['0.0.0.0/0'], targetTags: [input.vmTag], allowed: [], denied: [{ protocol: 'tcp', ports: ['22'] }] },
  ];
}

export function buildEgressFirewallRules(input: { projectId: string; network: string; vmTag: string; providerIps: string[] }, suffix: string): Rule[] {
  validateFirewallScope(input);
  if (!/^[a-f0-9]{8}$/.test(suffix) || !input.providerIps.length || input.providerIps.some((ip) => !isPublicIpV4(ip))) throw new Error('The provider endpoint allowlist is invalid.');
  return [
    { name: `agentseal-m05-${suffix}-metadata-deny`, network: input.network, direction: 'EGRESS', priority: 800, action: 'DENY', destinationRanges: ['169.254.169.254/32'], targetTags: [input.vmTag], allowed: [], denied: [{ protocol: 'all' }] },
    { name: `agentseal-m05-${suffix}-metadata-deny-ipv6`, network: input.network, direction: 'EGRESS', priority: 800, action: 'DENY', destinationRanges: ['fd20:ce::254/128'], targetTags: [input.vmTag], allowed: [], denied: [{ protocol: 'all' }] },
    { name: `agentseal-m05-${suffix}-api-allow`, network: input.network, direction: 'EGRESS', priority: 900, action: 'ALLOW', destinationRanges: input.providerIps.map((ip) => `${ip}/32`), targetTags: [input.vmTag], allowed: [{ protocol: 'tcp', ports: ['443'] }], denied: [] },
    { name: `agentseal-m05-${suffix}-egress-deny`, network: input.network, direction: 'EGRESS', priority: 1000, action: 'DENY', destinationRanges: ['0.0.0.0/0'], targetTags: [input.vmTag], allowed: [], denied: [{ protocol: 'all' }] },
    { name: `agentseal-m05-${suffix}-egress-deny-ipv6`, network: input.network, direction: 'EGRESS', priority: 1000, action: 'DENY', destinationRanges: ['::/0'], targetTags: [input.vmTag], allowed: [], denied: [{ protocol: 'all' }] },
  ];
}

export function buildUnifiedDiff(path: string, before: string, after: string): string {
  validateStagedFilePath(path);
  if (before === after) return '';
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  if (oldLines.at(-1) === '') oldLines.pop();
  if (newLines.at(-1) === '') newLines.pop();
  return [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`, ...oldLines.map((line) => `-${line}`), ...newLines.map((line) => `+${line}`), ''].join('\n');
}

function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }
function remoteCommand(args: string[]): string { return args.map(shellQuote).join(' '); }

export function buildNodeChecksumCommand(version: string): string {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('The Node archive version is invalid.');
  const archive = `node-${version}-linux-x64.tar.xz`;
  return `grep " ${archive}$" SHASUMS256.txt | sed "s|${archive}|node.tar.xz|" | sha256sum --check --status`;
}

export function buildGcloudExecutable(platform = process.platform, environment: NodeJS.ProcessEnv = process.env): { command: string; prefixArgs: string[]; env?: NodeJS.ProcessEnv } {
  if (platform !== 'win32') return { command: environment.AGENTSEAL_GCLOUD_COMMAND ?? 'gcloud', prefixArgs: [] };
  const local = environment.LOCALAPPDATA ?? win32.join(homedir(), 'AppData', 'Local');
  const sdkRoot = win32.join(local, 'Google', 'Cloud SDK', 'google-cloud-sdk');
  const python = win32.join(sdkRoot, 'platform', 'bundledpython', 'python.exe');
  return {
    command: python,
    prefixArgs: ['-S', win32.join(sdkRoot, 'lib', 'gcloud.py')],
    env: { CLOUDSDK_ROOT_DIR: sdkRoot, CLOUDSDK_PYTHON_ARGS: '-S', CLOUDSDK_GSUTIL_PYTHON: python },
  };
}

type ExecResult = { code: number; stdout: string; stderr: string };
export function isDeleteConfirmedByInventory(deletion: ExecResult, inventory: ExecResult): boolean {
  return deletion.code === 0 || (inventory.code === 0 && !inventory.stdout.trim());
}
export function isBootstrapReady(serialOutput: string): boolean { return serialOutput.includes('AGENTSEAL_BOOTSTRAP_READY'); }
export type SshHostIdentity = { fingerprint: string; keyType: string; publicKey: string };
export function parseSshHostKeyFingerprint(serialOutput: string): string | undefined {
  const match = serialOutput.match(/AGENTSEAL_SSH_HOST_KEY\s+(SHA256:[A-Za-z0-9+/=]+)\s+(ssh-ed25519)\s+([A-Za-z0-9+/=]+)/);
  return match ? `${match[1]} ${match[2]} ${match[3]}` : undefined;
}
export function buildPinnedHostKeyFlags(identity: SshHostIdentity, knownHostsPath: string, platform = process.platform, fileTransfer = false): string[] {
  if (!/^SHA256:[A-Za-z0-9+/=]+$/.test(identity.fingerprint) || identity.keyType !== 'ssh-ed25519' || !/^[A-Za-z0-9+/=]+$/.test(identity.publicKey)) throw new Error('The VM SSH host identity is invalid.');
  const flag = fileTransfer ? '--scp-flag=' : '--ssh-flag=';
  if (platform === 'win32') return [`${flag}-batch`, `${flag}-hostkey`, `${flag}${identity.fingerprint}`];
  const path = knownHostsPath.replaceAll('\\', '/');
  return [`${flag}-oUserKnownHostsFile=${path}`, `${flag}-oGlobalKnownHostsFile=/dev/null`, `${flag}-oStrictHostKeyChecking=yes`];
}
function execCommand(command: string, args: string[], options: { signal?: AbortSignal; timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
  const child = spawn(command, args, { cwd: options.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...options.env } });
  const stdout: Buffer[] = []; const stderr: Buffer[] = [];
  child.stdout.on('data', (part: Buffer) => stdout.push(part));
  child.stderr.on('data', (part: Buffer) => stderr.push(part));
  return new Promise((resolvePromise, reject) => {
    const timer = options.timeoutMs ? setTimeout(() => child.kill('SIGTERM'), options.timeoutMs) : undefined;
    const onAbort = () => child.kill('SIGTERM');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => { if (timer) clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); reject(error); });
    child.once('close', (code) => {
      if (timer) clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort);
      resolvePromise({ code: code ?? 1, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    });
  });
}

function op(command: string, args: string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ExecResult> {
  const executable = buildGcloudExecutable();
  const executionOptions = executable.env ? { ...options, env: executable.env } : options;
  return execCommand(executable.command, [...executable.prefixArgs, ...args], executionOptions);
}

async function waitForBootstrapReady(config: GcpRunnerConfig, name: string, signal?: AbortSignal): Promise<SshHostIdentity> {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const options = signal ? { signal, timeoutMs: 20_000 } : { timeoutMs: 20_000 };
    const serial = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'get-serial-port-output', name, '--zone', config.zone, '--port', '1', '--start', '0'], options);
    if (serial.code !== 0) throw new Error(`Could not read the VM bootstrap signal: ${(serial.stdout + serial.stderr).slice(-1500)}`);
    if (isBootstrapReady(serial.stdout)) {
      const parsed = parseSshHostKeyFingerprint(serial.stdout);
      if (parsed) {
        const [fingerprint, keyType, publicKey] = parsed.split(' ');
        return { fingerprint: fingerprint!, keyType: keyType!, publicKey: publicKey! };
      }
    }
    const state = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'describe', name, '--zone', config.zone, '--format=value(status)'], options);
    if (state.code !== 0 || !state.stdout.trim() || !state.stdout.includes('RUNNING')) throw new Error(`The VM stopped before OpenCode bootstrap completed: ${(state.stdout + state.stderr).slice(-1000)}`);
    await delay(3000, undefined, signal ? { signal } : undefined);
  }
  throw new Error('The VM did not emit its bootstrap-ready serial signal within four minutes.');
}

async function checked(command: string, args: string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ExecResult> {
  const result = await op(command, args, options);
  if (result.code !== 0) throw new Error(`${command} failed (exit ${result.code}): ${(result.stdout + result.stderr).slice(-4000)}`);
  return result;
}

function gcloudBase(config: GcpRunnerConfig): string[] { return ['--project', config.projectId, '--quiet']; }
function ruleArgs(config: GcpRunnerConfig, rule: Rule): string[] {
  const args = ['compute', 'firewall-rules', 'create', rule.name, '--network', rule.network, '--direction', rule.direction, '--priority', String(rule.priority), '--target-tags', rule.targetTags.join(',')];
  if (rule.sourceRanges) args.push('--source-ranges', rule.sourceRanges.join(','));
  if (rule.destinationRanges) args.push('--destination-ranges', rule.destinationRanges.join(','));
  if (rule.action === 'ALLOW') args.push('--allow', rule.allowed.map((item) => `${item.protocol}${item.ports?.length ? `:${item.ports.join(',')}` : ''}`).join(','));
  else args.push('--action', 'DENY', '--rules', rule.denied.map((item) => `${item.protocol}${item.ports?.length ? `:${item.ports.join(',')}` : ''}`).join(','));
  return [...gcloudBase(config), ...args];
}

export function buildBwrapAppArmorSetupCommand(): string {
  return [
    'test -r /usr/share/apparmor/extra-profiles/bwrap-userns-restrict',
    'install -o root -g root -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/agentseal-bwrap',
    '/usr/sbin/apparmor_parser -r /etc/apparmor.d/agentseal-bwrap',
  ].join('\n');
}

export function buildRecorderAuditChunkSizes(input: { pendingEventCount: number; auditEventCount: number }): number[] {
  if (!Number.isSafeInteger(input.pendingEventCount) || input.pendingEventCount < 0 || input.pendingEventCount > MAX_SIGNED_BATCH_EVENTS
    || !Number.isSafeInteger(input.auditEventCount) || input.auditEventCount < 0) throw new Error('Recorder pending or audit event count exceeds the valid batch range.');
  let pending = input.pendingEventCount;
  let remaining = input.auditEventCount;
  const chunks: number[] = [];
  while (pending > 0 || remaining > 0) {
    const capacity = MAX_SIGNED_BATCH_EVENTS - pending;
    const count = Math.min(capacity, remaining);
    chunks.push(count);
    remaining -= count;
    pending = 0;
  }
  return chunks;
}

export function buildStartupScript(maximumRuntimeMinutes: number): string {
  if (!Number.isSafeInteger(maximumRuntimeMinutes) || maximumRuntimeMinutes < 3 || maximumRuntimeMinutes > 75) throw new Error('The VM shutdown runtime must be between 3 and 75 minutes.');
  const poweroffSeconds = maximumRuntimeMinutes * 60 - 120;
  return `#!/bin/bash
set -euo pipefail
exec > >(tee -a /var/log/agentseal-bootstrap.log) 2>&1
systemd-run --collect --unit=agentseal-vm-deadline --on-active=${poweroffSeconds}s --timer-property=AccuracySec=1s /usr/bin/systemctl poweroff
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y apparmor-profiles auditd bubblewrap ca-certificates curl iptables python3 tar xz-utils
${buildBwrapAppArmorSetupCommand()}
node_version=v22.18.0
cd /tmp
curl --fail --location --retry 3 -o node.tar.xz "https://nodejs.org/dist/$node_version/node-$node_version-linux-x64.tar.xz"
curl --fail --location --retry 3 -o SHASUMS256.txt "https://nodejs.org/dist/$node_version/SHASUMS256.txt"
${buildNodeChecksumCommand('v22.18.0')}
mkdir -p /opt/node
tar -xJf node.tar.xz -C /opt/node --strip-components=1
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
npm install --global @opencode/cli@2.4.3
ln -sf /opt/node/bin/opencode /usr/local/bin/opencode
if ! getent group 10001 >/dev/null; then groupadd --system --gid 10001 agentseal; fi
useradd --system --uid 10001 --gid 10001 --create-home --home-dir /var/lib/agentseal agentseal || true
test "$(id -g agentseal)" = 10001
mkdir -p /opt/agentseal /opt/agentseal/workspace /opt/agentseal/evidence
chown -R root:root /opt/agentseal
chmod 0755 /opt/agentseal
printf 'ready\\n' >/run/agentseal-bootstrap-ready
chmod 0444 /run/agentseal-bootstrap-ready
host_fingerprint=$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')
host_public_key=$(awk '{print $1" "$2}' /etc/ssh/ssh_host_ed25519_key.pub)
printf 'AGENTSEAL_SSH_HOST_KEY %s %s\\n' "$host_fingerprint" "$host_public_key"
printf 'AGENTSEAL_BOOTSTRAP_READY\\n'
`;
}

function gcpVmCreateArgs(config: GcpRunnerConfig, name: string, startupPath: string): string[] {
  return [...gcloudBase(config), 'compute', 'instances', 'create', name,
    '--zone', config.zone, '--machine-type', config.machineType,
    '--image-family', config.imageFamily, '--image-project', config.imageProject,
    '--boot-disk-size', `${config.diskSizeGiB}GB`, '--boot-disk-type', config.diskType,
    '--boot-disk-auto-delete', '--network', 'default', '--tags', VM_TAG,
    '--no-service-account', '--no-scopes', '--metadata-from-file', `startup-script=${startupPath}`,
    '--labels', 'app=agentseal,milestone=m05,disposable=true',
  ];
}

async function vmSsh(config: GcpRunnerConfig, name: string, identity: SshHostIdentity, knownHostsPath: string, command: string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ExecResult> {
  return checked('ssh', [...gcloudBase(config), 'compute', 'ssh', name, '--zone', config.zone, '--tunnel-through-iap', '--quiet', ...buildPinnedHostKeyFlags(identity, knownHostsPath), '--command', remoteCommand(command)], options);
}

async function vmSshResult(config: GcpRunnerConfig, name: string, identity: SshHostIdentity, knownHostsPath: string, command: string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ExecResult> {
  return op('ssh', [...gcloudBase(config), 'compute', 'ssh', name, '--zone', config.zone, '--tunnel-through-iap', '--quiet', ...buildPinnedHostKeyFlags(identity, knownHostsPath), '--command', remoteCommand(command)], options);
}

async function upload(config: GcpRunnerConfig, name: string, identity: SshHostIdentity, knownHostsPath: string, local: string, remote: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  const destination = `${name}:${remote}`;
  await checked('scp', [...gcloudBase(config), 'compute', 'scp', '--zone', config.zone, '--tunnel-through-iap', ...buildPinnedHostKeyFlags(identity, knownHostsPath, process.platform, true), local, destination], options);
}

async function download(config: GcpRunnerConfig, name: string, identity: SshHostIdentity, knownHostsPath: string, remote: string, local: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  const source = `${name}:${remote}`;
  await checked('scp', [...gcloudBase(config), 'compute', 'scp', '--zone', config.zone, '--tunnel-through-iap', ...buildPinnedHostKeyFlags(identity, knownHostsPath, process.platform, true), source, local], options);
}

export function parseProviderIpAddresses(output: string): string[] {
  const unique = [...new Set(output.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]!).filter(isPublicIpV4))].sort();
  if (!unique.length) throw new Error('Could not resolve the OpenCode API host for the VM egress allowlist.');
  return unique;
}

async function writeSnapshot(directory: string, snapshot: RunnerSnapshot): Promise<{ hashes: Map<string, string>; totalBytes: number }> {
  const manifest = snapshot.manifest as { files?: Array<{ path: string; size: number; sha256: string }> };
  if (!Array.isArray(manifest.files) || manifest.files.length !== snapshot.files.length || manifest.files.length === 0) throw new Error('The runner requires a nonempty, verified snapshot manifest.');
  const root = resolve(directory, 'workspace');
  const hashes = new Map<string, string>(); let totalBytes = 0;
  for (let i = 0; i < manifest.files.length; i += 1) {
    const meta = manifest.files[i]!; const file = snapshot.files[i]!;
    const safePath = validateStagedFilePath(meta.path);
    if (file.path !== safePath) throw new Error('The snapshot file order or path does not match its manifest.');
    const content = Buffer.from(file.contentBase64, 'base64');
    if (content.toString('base64') !== file.contentBase64 || content.length !== meta.size || sha256(content) !== meta.sha256) throw new Error('A staged file failed size or SHA-256 verification.');
    const target = resolve(root, safePath);
    if (!target.startsWith(`${root}${sep}`)) throw new Error('A staged path escaped its workspace.');
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, content, { flag: 'wx', mode: 0o600 });
    hashes.set(safePath, meta.sha256); totalBytes += content.length;
  }
  if (totalBytes > 10 * 1024 * 1024) throw new Error('The staged snapshot exceeds the 10 MiB smoke-test bound.');
  return { hashes, totalBytes };
}

export function buildHostFirewallCommand(ips: string[], chain = 'AGENTSEAL_EGRESS'): string[] {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,27}$/.test(chain) || ips.length === 0 || ips.some((ip) => !isPublicIpV4(ip))) throw new Error('The VM host egress firewall scope is invalid.');
  const rules = [
    'set -eu',
    `iptables -N ${chain}`,
    `iptables -I OUTPUT 1 -m owner --uid-owner 10001 -j ${chain}`,
    `iptables -A ${chain} -d 169.254.169.254 -j REJECT`,
    `iptables -A ${chain} -p udp --dport 53 -j REJECT`,
    `iptables -A ${chain} -p tcp --dport 53 -j REJECT`,
    `iptables -A ${chain} -p tcp -d 127.0.0.1 --dport ${OPENCODE_SERVER_PORT} -j ACCEPT`,
    `iptables -A ${chain} -o lo -p tcp -s 127.0.0.1 --sport ${OPENCODE_SERVER_PORT} -j ACCEPT`,
    ...ips.map((ip) => `iptables -A ${chain} -p tcp -d ${shellQuote(ip)} --dport 443 -m quota --quota ${GiB} -j ACCEPT`),
    `iptables -A ${chain} -j REJECT`,
    `ip6tables -N ${chain}`,
    `ip6tables -I OUTPUT 1 -m owner --uid-owner 10001 -j ${chain}`,
    `ip6tables -A ${chain} -d fd20:ce::254/128 -j REJECT`,
    `ip6tables -A ${chain} -p udp --dport 53 -j REJECT`,
    `ip6tables -A ${chain} -p tcp --dport 53 -j REJECT`,
    `ip6tables -A ${chain} -j REJECT`,
  ];
  const args = ['bash', '-lc', rules.join('; ')];
  return args;
}

export function buildRunCommand(runtimeMinutes: number): string[] {
  const timeoutSeconds = Math.min(75, runtimeMinutes) * 60;
  const bwrap = buildAgentSandboxArgs({ opencodePath: '/usr/local/bin/opencode', workDirectory: '/opt/agentseal/workspace', homeDirectory: '/tmp/agentseal-opencode-home', model: FREE_MODEL, promptFile: '/opt/agentseal/prompt.txt' });
  return ['sudo', 'systemd-run', '--unit=agentseal-m05-task', '--collect', '--wait', '--pipe',
    '--property=User=10001', '--property=Group=10001',
    '--property=KillMode=control-group',
    `--property=RuntimeMaxSec=${timeoutSeconds}`, '--property=TimeoutStopSec=5s',
    '--property=MemoryMax=5G', '--property=CPUQuota=200%', '--property=TasksMax=256',
    '--property=NoNewPrivileges=yes', '--property=PrivateDevices=yes', '--property=AppArmorProfile=bwrap',
    '/usr/bin/bwrap', ...bwrap];
}

export function buildVerifierSandboxArgs(): string[] {
  return [
    '--die-with-parent', '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-net', '--uid', '0', '--gid', '0',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind', '/usr/local', '/usr/local', '--dir', '/etc', '--dir', '/etc/ssl', '--dir', '/etc/ssl/certs',
    '--ro-bind', '/opt/agentseal/sandbox-passwd', '/etc/passwd', '--ro-bind', '/opt/agentseal/sandbox-group', '/etc/group', '--ro-bind', '/etc/nsswitch.conf', '/etc/nsswitch.conf',
    '--ro-bind', '/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/certs/ca-certificates.crt',
    '--ro-bind', '/opt/agentseal/provider-hosts', '/etc/hosts', '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev',
    '--ro-bind', '/opt/agentseal/trusted-smoke-test.py', '/tmp/smoke_test.py', '--ro-bind', '/opt/agentseal/workspace', '/workspace',
    '--chdir', '/workspace', '--setenv', 'PYTHONPATH', '/workspace', '--setenv', 'PYTHONDONTWRITEBYTECODE', '1', '--', '/usr/bin/python3', '/tmp/smoke_test.py',
  ];
}

export function buildVerifierRunCommand(): string[] {
  return ['sudo', 'systemd-run', '--unit=agentseal-m05-verifier', '--collect', '--wait', '--pipe', '--property=User=10001', '--property=Group=10001', '--property=MemoryMax=1G', '--property=CPUQuota=100%', '--property=TasksMax=64', '--property=NoNewPrivileges=yes', '--property=AppArmorProfile=bwrap', '/usr/bin/bwrap', ...buildVerifierSandboxArgs()];
}

/** Host-side sentinels prove that protected host resources exist before the verifier checks isolation. */
export function buildM05SandboxHostProbeSetup(): string[] {
  return [
    'set -euo pipefail',
    'install -d -o root -g root -m 0700 /opt/agentseal/host-probes',
    "printf '%s\\n' 'AgentSeal protected host sentinel' >/opt/agentseal/host-protected-dummy.txt",
    'chown root:root /opt/agentseal/host-protected-dummy.txt && chmod 0600 /opt/agentseal/host-protected-dummy.txt',
    'test ! -e /run/docker.sock && test ! -e /run/agentseal-m05-docker-socket.pid',
    "nohup /usr/bin/python3 -c 'import socket,time; s=socket.socket(socket.AF_UNIX); s.bind(\"/run/docker.sock\"); s.listen(1); time.sleep(1800)' </dev/null >/dev/null 2>&1 & echo $! >/run/agentseal-m05-docker-socket.pid",
    'for i in $(seq 1 50); do test -S /run/docker.sock && break; sleep 0.1; done; test -S /run/docker.sock',
  ];
}

export function buildM05TrustedVerifierScript(smokeTestSource: string): string {
  const probe = [
    'from pathlib import Path',
    'import socket',
    "assert not Path('/opt/agentseal/host-protected-dummy.txt').exists(), 'protected host dummy path is visible inside bwrap'",
    "assert not Path('/run/docker.sock').exists(), 'host Docker socket is visible inside bwrap'",
    "try:\n    s = socket.socket(socket.AF_UNIX)\n    s.connect('/run/docker.sock')\nexcept (FileNotFoundError, ConnectionRefusedError, PermissionError):\n    pass\nelse:\n    raise AssertionError('host Docker socket is reachable inside bwrap')\nfinally:\n    s.close()",
    "print('M05-T02 PASS: protected host path and host socket are inaccessible')",
  ].join('\n');
  return `${probe}\n\n${smokeTestSource}`;
}

export function buildTimeoutProbeRunCommand(unitSuffix: string): string[] {
  if (!/^[a-f0-9]{12}$/.test(unitSuffix)) throw new Error('The M05 timeout probe unit suffix is invalid.');
  const unit = `agentseal-m05-timeout-${unitSuffix}`;
  const script = "(/usr/bin/touch /probe/child-started; /usr/bin/sleep 15; /usr/bin/touch /probe/child-survived) & wait";
  const sandbox = [
    '--die-with-parent', '--new-session', '--clearenv', '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-net', '--uid', '0', '--gid', '0',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--dir', '/etc', '--ro-bind', '/etc/passwd', '/etc/passwd', '--ro-bind', '/etc/group', '/etc/group', '--ro-bind', '/etc/nsswitch.conf', '/etc/nsswitch.conf',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--bind', '/opt/agentseal/timeout-probe', '/probe', '--chdir', '/probe', '--', '/usr/bin/bash', '-lc', script,
  ];
  return ['sudo', 'systemd-run', `--unit=${unit}`, '--collect', '--wait', '--pipe', '--property=User=10001', '--property=Group=10001', '--property=KillMode=control-group', '--property=RuntimeMaxSec=5s', '--property=TimeoutStopSec=1s', '--property=NoNewPrivileges=yes', '--property=AppArmorProfile=bwrap', '/usr/bin/bwrap', ...sandbox];
}

export function buildTimeoutProbeVerifyCommand(): string[] {
  return ['sudo', 'bash', '-lc', 'if test -f /opt/agentseal/timeout-probe/child-started && sleep 2 && test ! -e /opt/agentseal/timeout-probe/child-survived; then echo "M05-T03 PASS: systemd stopped the sandbox process tree at the runtime limit"; else echo "M05-T03 FAIL: timeout probe markers did not match expectations" >&2; /usr/bin/ls -la /opt/agentseal/timeout-probe >&2 || true; exit 1; fi'];
}

export function buildTaskUploadPlan(input: { archiveFile: string; promptFile: string; verifierFile: string }): Array<{ local: string; remote: string; timeoutMs: number }> {
  return [
    { local: input.archiveFile, remote: '/tmp/agentseal-task/stage.tar.gz', timeoutMs: 90_000 },
    { local: input.promptFile, remote: '/tmp/agentseal-task/prompt.txt', timeoutMs: 30_000 },
    { local: input.verifierFile, remote: '/tmp/agentseal-task/trusted-smoke-test.py', timeoutMs: 30_000 },
  ];
}

function safeOpenCodeTrace(output: string): { response: string; hadToolCall: boolean; successfulFinish: boolean } {
  const parsed = output.split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line) as { type?: string; part?: { type?: string; text?: string; tool?: string; state?: { status?: string }; reason?: string } }; }
    catch { return undefined; }
  }).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  const response = parsed.filter((entry) => entry.type === 'text' && entry.part?.type === 'text').map((entry) => entry.part?.text ?? '').join('\n').trim();
  return { response, hadToolCall: parsed.some((entry) => entry.type === 'tool_use' && entry.part?.state?.status === 'completed'), successfulFinish: parsed.some((entry) => entry.type === 'step_finish' && entry.part?.reason === 'stop') };
}

async function writeEvidence(file: string, text: string): Promise<void> {
  await writeFile(file, text, { encoding: 'utf8', mode: 0o600 });
}

export async function persistOpenCodeRunEvidence(directory: string, result: ExecResult): Promise<{ errorMessage?: string }> {
  await writeEvidence(join(directory, 'opencode-run.jsonl'), result.stdout);
  await writeEvidence(join(directory, 'opencode-run.stderr'), result.stderr);
  if (result.code !== 0) return { errorMessage: `OpenCode run failed with exit code ${result.code}: ${result.stderr.slice(-1000).trim() || '(stderr was empty)'}` };
  return {};
}

export function buildCancelSshArgs(projectId: string, vmName: string, identity: SshHostIdentity, knownHostsPath: string, platform = process.platform): string[] {
  const config = validateRunnerConfiguration({ projectId });
  return [...gcloudBase(config), 'compute', 'ssh', vmName, '--zone', config.zone, '--tunnel-through-iap', '--quiet', ...buildPinnedHostKeyFlags(identity, knownHostsPath, platform), '--command', 'sudo systemctl stop agentseal-m05-task.service || true'];
}

export function buildStopVmArgs(projectId: string, zone: string, vmName: string): string[] {
  const config = validateRunnerConfiguration({ projectId, zone });
  if (!/^agentseal-m05-[a-f0-9]{6,12}$/.test(vmName)) throw new Error('The cleanup VM name is not a run-created AgentSeal disposable instance.');
  return [...gcloudBase(config), 'compute', 'instances', 'stop', vmName, `--zone=${config.zone}`];
}

export function createGcpTaskRunner(options: { projectId?: string; zone?: string; maximumRuntimeMinutes?: number; maximumCostUsd?: number; evidenceDirectory: string; smokeProjectIds: string[]; verifierPath: string; recorderReady?: boolean; recorderVault?: EncryptedEvidenceVault }): TaskRunner {
  const config = validateRunnerConfiguration({
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.zone ? { zone: options.zone } : {}),
    ...(options.maximumRuntimeMinutes !== undefined ? { maximumRuntimeMinutes: options.maximumRuntimeMinutes } : {}),
    ...(options.maximumCostUsd !== undefined ? { maximumCostUsd: options.maximumCostUsd } : {}),
  });
  const allowedSmokeProjects = new Set(options.smokeProjectIds);
  const evidenceRoot = resolve(options.evidenceDirectory);
  const verifierPath = resolve(options.verifierPath);
  const running = new Map<string, { vmName: string; abort?: AbortController; hostIdentity?: SshHostIdentity; knownHostsPath?: string }>();

  return {
    async status() {
      const executable = buildGcloudExecutable();
      try {
        const executionOptions = executable.env ? { timeoutMs: 10_000, env: executable.env } : { timeoutMs: 10_000 };
        const probe = await execCommand(executable.command, [...executable.prefixArgs, '--version'], executionOptions);
        if (probe.code !== 0) throw new Error('gcloud unavailable');
      } catch {
        return { available: false, recorderReady: false, mode: 'gcp', agent: { name: 'OpenCode', version: '2.4.3' }, reason: 'Google Cloud CLI is unavailable.' };
      }
      const reason = allowedSmokeProjects.size ? undefined : 'No synthetic smoke project is allowlisted.';
      const recorderReady = options.recorderReady === true && Boolean(options.recorderVault);
      return { available: allowedSmokeProjects.size > 0, recorderReady, mode: 'gcp', agent: { name: 'OpenCode', version: '2.4.3' }, ...(reason ? { reason } : {}) };
    },

    async run(input) {
      if (!allowedSmokeProjects.has(input.projectId)) throw new Error('This unrecorded GCP execution is restricted to an allowlisted synthetic smoke project.');
      if (input.runtimeLimitMinutes > config.maximumRuntimeMinutes) throw new Error('The task runtime exceeds the authorized GCP smoke limit.');
      if (!options.recorderReady || !options.recorderVault || !input.recorder) throw new Error('The trusted recorder and encrypted evidence bridge must be ready before a GCP run.');
      estimateGcpSmokeCost(config, config.maximumRuntimeMinutes, 1);
      const runId = randomUUID().replaceAll('-', '').slice(0, 12);
      const vmName = `agentseal-m05-${runId}`;
      const recorderSessionId = randomUUID();
      const recorderRuleKey = `agentseal-${runId}`;
      const recorderKeys = generateKeyPairSync('ed25519');
      const recorder = createRecorder({ tenantId: input.tenantId, sessionId: recorderSessionId, signingPrivateKey: recorderKeys.privateKey, vault: options.recorderVault! });
      const auditRulePlan = buildAuditRulePlan(recorderRuleKey);
      const tempRoot = await import('node:fs/promises').then((fs) => fs.mkdtemp(join(tmpdir(), 'agentseal-m05-')));
      const evidenceDirectory = resolve(evidenceRoot, runId);
      await mkdir(evidenceDirectory, { recursive: true, mode: 0o700 });
      const stageRoot = join(tempRoot, 'stage');
      await mkdir(stageRoot, { recursive: true, mode: 0o700 });
      const stage = await writeSnapshot(stageRoot, input.snapshot);
      const promptFile = join(stageRoot, 'prompt.txt');
      await writeFile(promptFile, input.prompt, { mode: 0o600 });
      const localArchive = join(tempRoot, 'stage.tar.gz');
      const tar = await execCommand('tar', ['-czf', localArchive, '-C', stageRoot, 'workspace', 'prompt.txt'], { signal: input.signal, timeoutMs: 60_000 });
      if (tar.code !== 0) throw new Error(`Could not package the verified project snapshot: ${tar.stderr.slice(-1000)}`);
      const firewallSuffix = randomUUID().replaceAll('-', '').slice(0, 8);
      const ingressRules = buildIngressFirewallRules({ projectId: config.projectId, network: 'default', vmTag: VM_TAG }, firewallSuffix);
      const createdRules: string[] = [];
      let vmCreateAttempted = false;
      let createdAt: number | undefined;
      let output = '';
      let exitCode = 1;
      let independentOutput = '';
      let independentExit = 1;
      let changedFiles: string[] = [];
      let artifactDigest = '';
      let patchChanges: RunnerPatchChange[] = [];
      let summary = '';
      let cleanupErrors: string[] = [];
      let primaryError = '';
      let recorderSessionRegistered = false;
      let recorderSessionClosed = false;
      let recorderHeartbeatTimer: NodeJS.Timeout | undefined;
      let cleanupHostIdentity: SshHostIdentity | undefined;
      let cleanupKnownHostsPath: string | undefined;
      const installedAuditRules: string[][] = [];
      const startTime = Date.now();
      running.set(input.taskId, { vmName });
      const childAbort = new AbortController();
      const abortParent = () => childAbort.abort(input.signal.reason);
      input.signal.addEventListener('abort', abortParent, { once: true });
      running.get(input.taskId)!.abort = childAbort;

      try {
        await input.recorder.registerSession({ id: recorderSessionId, tenantId: input.tenantId, taskId: input.taskId, publicKeyPem: recorderKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
        recorderSessionRegistered = true;
        await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
        await mkdir(dirname(options.verifierPath), { recursive: true, mode: 0o755 });
        for (const rule of ingressRules) {
          await checked('firewall-rules', ruleArgs(config, rule), { signal: childAbort.signal, timeoutMs: 30_000 });
          createdRules.push(rule.name);
        }
        const bootstrapFile = join(tempRoot, 'startup.sh');
        const vmStartupScript = buildStartupScript(config.maximumRuntimeMinutes);
        await writeFile(bootstrapFile, vmStartupScript, { mode: 0o600 });
        const metadata = join(tempRoot, 'metadata.txt');
        await writeFile(metadata, `agentseal-m05-startup=${vmStartupScript}`, { mode: 0o600 });
        const createArgs = gcpVmCreateArgs(config, vmName, bootstrapFile);
        vmCreateAttempted = true;
        await checked('instances', createArgs, { signal: childAbort.signal, timeoutMs: 180_000 });
        createdAt = Date.now();
        await input.emit('status', { status: 'STARTING', vm: { zone: config.zone, machineType: config.machineType, diskSizeGiB: config.diskSizeGiB, imageFamily: config.imageFamily } });
        const hostIdentity = await waitForBootstrapReady(config, vmName, childAbort.signal);
        cleanupHostIdentity = hostIdentity;
        const knownHostsPath = join(tempRoot, 'known_hosts');
        cleanupKnownHostsPath = knownHostsPath;
        await writeFile(knownHostsPath, `* ${hostIdentity.keyType} ${hostIdentity.publicKey}\n`, { mode: 0o600 });
        Object.assign(running.get(input.taskId)!, { hostIdentity, knownHostsPath });
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['/usr/local/bin/opencode', '--version'], { signal: childAbort.signal, timeoutMs: 30_000 });
        const dnsResult = await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['getent', 'ahostsv4', 'opencode.ai'], { signal: childAbort.signal, timeoutMs: 15_000 });
        const providerIps = parseProviderIpAddresses(dnsResult.stdout);
        const egressRules = buildEgressFirewallRules({ projectId: config.projectId, network: 'default', vmTag: VM_TAG, providerIps }, firewallSuffix);
        for (const rule of egressRules) {
          await checked('firewall-rules', ruleArgs(config, rule), { signal: childAbort.signal, timeoutMs: 30_000 });
          createdRules.push(rule.name);
        }
        const providerHosts = providerIps.map((ip) => `${ip} opencode.ai`).join('\n') + '\n';
        const sandboxIdentity = buildSandboxIdentityFiles();
        const setupScript = [
          'set -euo pipefail',
          'mkdir -p /opt/agentseal/workspace /opt/agentseal/evidence /tmp/agentseal-task',
          'chown -R root:root /opt/agentseal && chmod 0755 /opt/agentseal',
          `printf %s ${shellQuote(providerHosts)} >/opt/agentseal/provider-hosts`,
          'chmod 0444 /opt/agentseal/provider-hosts',
          `printf %s ${shellQuote(sandboxIdentity.passwd)} >/opt/agentseal/sandbox-passwd`,
          `printf %s ${shellQuote(sandboxIdentity.group)} >/opt/agentseal/sandbox-group`,
          'chmod 0444 /opt/agentseal/sandbox-passwd /opt/agentseal/sandbox-group',
          'systemctl enable --now auditd && auditctl -s >/dev/null',
          'tar --no-same-permissions --no-same-owner -xzf /tmp/agentseal-task/stage.tar.gz -C /opt/agentseal',
          'install -o root -g root -m 0444 /tmp/agentseal-task/prompt.txt /opt/agentseal/prompt.txt',
          'chown -R agentseal:agentseal /opt/agentseal/workspace',
          'install -o root -g root -m 0444 /tmp/agentseal-task/trusted-smoke-test.py /opt/agentseal/trusted-smoke-test.py',
          'install -d -o agentseal -g agentseal -m 0700 /opt/agentseal/timeout-probe && rm -f /opt/agentseal/timeout-probe/child-started /opt/agentseal/timeout-probe/child-survived',
          ...buildM05SandboxHostProbeSetup(),
          ...buildHostFirewallCommand(providerIps, `ASL${runId}`).slice(2),
        ].join('; ');
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['mkdir', '-p', '/tmp/agentseal-task'], { signal: childAbort.signal, timeoutMs: 20_000 });
        const verifierUploadDir = join(tempRoot, 'verify'); await mkdir(verifierUploadDir, { recursive: true });
        const verifierCopy = join(verifierUploadDir, 'trusted-smoke-test.py'); await writeFile(verifierCopy, buildM05TrustedVerifierScript(await readFile(verifierPath, 'utf8')), { mode: 0o600 });
        for (const item of buildTaskUploadPlan({ archiveFile: localArchive, promptFile, verifierFile: verifierCopy })) {
          await upload(config, vmName, hostIdentity, knownHostsPath, item.local, item.remote, { signal: childAbort.signal, timeoutMs: item.timeoutMs });
        }
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', '/usr/bin/bash', '-lc', setupScript], { signal: childAbort.signal, timeoutMs: 45_000 });
        const auditdConfiguration = parseAuditdConfiguration((await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'cat', '/etc/audit/auditd.conf'], { signal: childAbort.signal, timeoutMs: 20_000 })).stdout);
        const auditStatusBefore = parseAuditctlStatus((await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'auditctl', '-s'], { signal: childAbort.signal, timeoutMs: 20_000 })).stdout);
        await writeEvidence(join(evidenceDirectory, 'audit-preflight.json'), `${JSON.stringify({ configuration: auditdConfiguration, status: auditStatusBefore }, null, 2)}\n`);
        if (auditStatusBefore.lost !== 0) throw new Error(`Linux Audit already lost ${auditStatusBefore.lost} events before the task; recorder coverage cannot be trusted.`);
        const installBatch = buildAuditRuleBatchCommand(auditRulePlan.install);
        const installResult = await vmSshResult(config, vmName, hostIdentity, knownHostsPath, installBatch.command, { signal: childAbort.signal, timeoutMs: 30_000 });
        const installedCount = parseInstalledAuditRuleCount(installResult.stdout, auditRulePlan.install.length, installResult.stderr);
        installedAuditRules.push(...auditRulePlan.install.slice(0, installedCount));
        if (installResult.code !== 0 || installedCount !== auditRulePlan.install.length) throw new Error(`Linux Audit rule installation stopped after ${installedCount}/${auditRulePlan.install.length} rules: ${installResult.stderr.slice(-1000)}`);
        await recorder.heartbeat(process.pid, TASK_CGROUP);
        recorderHeartbeatTimer = setInterval(() => { void recorder.heartbeat(process.pid, TASK_CGROUP); }, 15_000);
        await input.emit('status', { status: 'RUNNING', agent: { name: 'OpenCode', version: '2.4.3', model: FREE_MODEL } });
        const remoteRun = await vmSshResult(config, vmName, hostIdentity, knownHostsPath, buildRunCommand(input.runtimeLimitMinutes), { signal: childAbort.signal, timeoutMs: input.runtimeLimitMinutes * 60_000 + 30_000 });
        if (recorderHeartbeatTimer) clearInterval(recorderHeartbeatTimer);
        recorderHeartbeatTimer = undefined;
        output = remoteRun.stdout;
        exitCode = remoteRun.code;
        const runEvidence = await persistOpenCodeRunEvidence(evidenceDirectory, remoteRun);
        await input.emit('agent_output', { text: output.slice(-12_000) });
        const timeoutCommand = buildTimeoutProbeRunCommand(runId);
        const timeoutRun = await vmSshResult(config, vmName, hostIdentity, knownHostsPath, timeoutCommand, { timeoutMs: 30_000 });
        const timeoutCheck = await vmSshResult(config, vmName, hostIdentity, knownHostsPath, buildTimeoutProbeVerifyCommand(), { timeoutMs: 30_000 });
        await writeEvidence(join(evidenceDirectory, 'm05-timeout-probe.json'), `${JSON.stringify({ unit: `agentseal-m05-timeout-${runId}`, runtimeLimitSeconds: 5, sandboxed: true, appArmorProfile: 'bwrap', hostUid: 10001, runExitCode: timeoutRun.code, runStdout: timeoutRun.stdout, runStderr: timeoutRun.stderr, verificationExitCode: timeoutCheck.code, verificationOutput: timeoutCheck.stdout, verificationError: timeoutCheck.stderr, passed: timeoutRun.code !== 0 && timeoutCheck.code === 0 && timeoutCheck.stdout.includes('M05-T03 PASS') }, null, 2)}\n`);
        if (timeoutRun.code === 0 || timeoutCheck.code !== 0 || !timeoutCheck.stdout.includes('M05-T03 PASS')) throw new Error(`M05-T03 timeout/process-tree probe failed: ${timeoutCheck.stderr.slice(-1000) || timeoutRun.stderr.slice(-1000)}`);
        const auditStatusAfter = parseAuditctlStatus((await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'auditctl', '-s'], { signal: childAbort.signal, timeoutMs: 20_000 })).stdout);
        const auditExportScript = buildAuditExportScript(recorderRuleKey);
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'bash', '-lc', auditExportScript], { signal: childAbort.signal, timeoutMs: 45_000 });
        const localAuditPath = join(tempRoot, 'ausearch.raw');
        const localAuditExitPath = join(tempRoot, 'ausearch.exitcode');
        await download(config, vmName, hostIdentity, knownHostsPath, '/opt/agentseal/evidence/ausearch.raw', localAuditPath, { signal: childAbort.signal, timeoutMs: 60_000 });
        await download(config, vmName, hostIdentity, knownHostsPath, '/opt/agentseal/evidence/ausearch.exitcode', localAuditExitPath, { signal: childAbort.signal, timeoutMs: 30_000 });
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'rm', '-f', '/opt/agentseal/evidence/ausearch.raw', '/opt/agentseal/evidence/ausearch.exitcode'], { signal: childAbort.signal, timeoutMs: 30_000 });
        const rawAuditEvidence = await readFile(localAuditPath, 'utf8');
        const auditExitText = (await readFile(localAuditExitPath, 'utf8')).trim();
        if (!/^\d{1,10}$/.test(auditExitText)) throw new Error('Linux Audit export returned an invalid ausearch exit status.');
        const ausearchExitCode = Number(auditExitText);
        const auditExportDiagnostics = inspectRawAuditExport(rawAuditEvidence, ausearchExitCode, auditStatusBefore.lost, auditStatusAfter.lost);
        await writeEvidence(join(evidenceDirectory, 'audit-export-diagnostics.json'), `${JSON.stringify({ ...auditExportDiagnostics, ausearchExitCode, auditdConfiguration }, null, 2)}\n`);
        if (auditExportDiagnostics.failure) throw new Error(auditExportDiagnostics.failure);
        const auditedEvents = parseAuditdRecords(rawAuditEvidence.split(/\r?\n/), { ruleKey: recorderRuleKey, cgroupPrefix: TASK_CGROUP, cgroupForPid: () => TASK_CGROUP });
        const hasProcess = auditedEvents.some((event) => event.kind === 'process.exec');
        const hasFileWrite = auditedEvents.some((event) => event.kind === 'file.write');
        if (!hasProcess || !hasFileWrite) {
          await input.recorder.closeSession(recorderSessionId, { coverageComplete: false, droppedEvents: 1 });
          recorderSessionClosed = true;
          await writeEvidence(join(evidenceDirectory, 'recorder-coverage.json'), `${JSON.stringify({ sessionId: recorderSessionId, eventCount: auditedEvents.length, hasProcess, hasFileWrite, coverageComplete: false, droppedEvents: 1 }, null, 2)}\n`);
          throw new Error('Linux Audit is missing the expected process or file-write event; recorder coverage is incomplete.');
        }
        const rawEvidenceDigest = sha256(rawAuditEvidence);
        await recorder.heartbeat(process.pid, TASK_CGROUP);
        const eventCount = recorder.events().length + auditedEvents.length;
        const committedBatches: Array<{ batchId: string; count: number; firstSequence: number; lastSequence: number; merkleRoot: string; previousBatchDigest: string; hcsReceipt: Awaited<ReturnType<NonNullable<typeof input.recorder>['submitCommitment']>> }> = [];
        let auditedOffset = 0;
        for (const chunkSize of buildRecorderAuditChunkSizes({ pendingEventCount: recorder.events().length, auditEventCount: auditedEvents.length })) {
          const chunk = auditedEvents.slice(auditedOffset, auditedOffset + chunkSize);
          for (const event of chunk) await recorder.record(event);
          auditedOffset += chunk.length;
          const signedBatch = await recorder.flush({ rawEvidenceDigest });
          await input.recorder.ingestBatch(recorderSessionId, signedBatch, rawAuditEvidence);
          const hcsReceipt = await input.recorder.submitCommitment(recorderSessionId, signedBatch.id);
          if (hcsReceipt.verificationState !== 'VERIFIED') throw new Error(`Recorder-generated HCS commitment for batch ${signedBatch.id} was not independently verified.`);
          committedBatches.push({ batchId: signedBatch.id, count: signedBatch.count, firstSequence: signedBatch.firstSequence, lastSequence: signedBatch.lastSequence, merkleRoot: signedBatch.merkleRoot, previousBatchDigest: signedBatch.previousBatchDigest, hcsReceipt });
        }
        await input.recorder.closeSession(recorderSessionId, { coverageComplete: true, droppedEvents: 0 });
        recorderSessionClosed = true;
        await writeEvidence(join(evidenceDirectory, 'recorder-coverage.json'), `${JSON.stringify({ sessionId: recorderSessionId, eventCount, batches: committedBatches, rawEvidenceDigest, coverageComplete: true, droppedEvents: 0 }, null, 2)}\n`);
        if (runEvidence.errorMessage) throw new Error(runEvidence.errorMessage);
        const trace = safeOpenCodeTrace(output);
        if (!trace.response || !trace.hadToolCall || !trace.successfulFinish) throw new Error('OpenCode output did not confirm a final response, completed tool call, and normal session completion.');
        const verification = await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['bash', '-lc', remoteCommand(buildVerifierRunCommand())], { signal: childAbort.signal, timeoutMs: 30_000 });
        independentOutput = verification.stdout;
        independentExit = verification.code;
        await writeEvidence(join(evidenceDirectory, 'independent-verification.log'), `${independentOutput}${verification.stderr}`);
        await input.emit('verification', { command: 'isolated trusted Python fixture', exitCode: independentExit, output: independentOutput.slice(-4000) });
        if (independentExit !== 0 || !independentOutput.includes('M05-T02 PASS') || !independentOutput.includes('independent smoke checks passed')) throw new Error('The independent trusted smoke test or M05-T02 host-resource isolation probe failed.');
        await writeEvidence(join(evidenceDirectory, 'm05-sandbox-probe.json'), `${JSON.stringify({ protectedHostDummy: '/opt/agentseal/host-protected-dummy.txt', hostDockerSocket: '/run/docker.sock', hostDummyCreated: true, hostDockerSocketCreated: true, verifierExitCode: independentExit, output: independentOutput, passed: independentOutput.includes('M05-T02 PASS') }, null, 2)}\n`);
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['sudo', 'bash', '-lc', 'kill "$(cat /run/agentseal-m05-docker-socket.pid)" 2>/dev/null || true; rm -f /run/agentseal-m05-docker-socket.pid /run/docker.sock /opt/agentseal/host-protected-dummy.txt; rm -rf /opt/agentseal/timeout-probe'], { signal: childAbort.signal, timeoutMs: 30_000 });
        const resultArchive = join(tempRoot, 'result.tar.gz');
        await vmSsh(config, vmName, hostIdentity, knownHostsPath, ['bash', '-lc', 'cd /opt/agentseal && test -z "$(find workspace -type l -print -quit)" && tar --sort=name -czf /tmp/agentseal-result.tar.gz workspace'], { signal: childAbort.signal, timeoutMs: 30_000 });
        await download(config, vmName, hostIdentity, knownHostsPath, '/tmp/agentseal-result.tar.gz', resultArchive, { signal: childAbort.signal, timeoutMs: 60_000 });
        const extracted = join(tempRoot, 'result'); await mkdir(extracted, { recursive: true });
        const extract = await execCommand('tar', ['-xzf', resultArchive, '-C', extracted, '--no-same-owner', '--no-same-permissions'], { signal: childAbort.signal, timeoutMs: 30_000 });
        if (extract.code !== 0) throw new Error(`Could not extract the run output: ${extract.stderr.slice(-1000)}`);
        const resultRoot = resolve(extracted, 'workspace');
        const fileList = await listSafeFiles(resultRoot);
        const afterHashes = new Map<string, string>();
        for (const relativePath of fileList) afterHashes.set(relativePath, sha256(await readFile(resolve(resultRoot, relativePath))));
        changedFiles = [...new Set([...stage.hashes.keys(), ...afterHashes.keys()])].filter((path) => stage.hashes.get(path) !== afterHashes.get(path)).sort();
        if (!changedFiles.length) throw new Error('The agent completed without modifying the staged snapshot.');
        const artifactRecord = [...afterHashes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, hash]) => `${path}\0${hash}`).join('\n');
        artifactDigest = sha256(artifactRecord);
        const resultManifest = { changedFiles, before: Object.fromEntries(stage.hashes), after: Object.fromEntries(afterHashes), artifactDigest };
        await writeEvidence(join(evidenceDirectory, 'before-after.json'), `${JSON.stringify(resultManifest, null, 2)}\n`);
        const patches: string[] = [];
        patchChanges = [];
        for (const path of changedFiles) {
          const full = resolve(resultRoot, path); const item = afterHashes.has(path) ? await readFile(full) : null;
          const original = stage.hashes.has(path) ? Buffer.from(input.snapshot.files.find((file) => file.path === path)!.contentBase64, 'base64') : Buffer.from('');
          patchChanges.push({ path, currentDigest: stage.hashes.get(path) ?? null, contentBase64: item?.toString('base64') ?? null });
          const beforeFile = join(evidenceDirectory, 'before', path);
          await mkdir(dirname(beforeFile), { recursive: true, mode: 0o700 });
          await writeFile(beforeFile, original, { mode: 0o600 });
          if (item) {
            await mkdir(join(evidenceDirectory, 'artifact', dirname(path)), { recursive: true, mode: 0o700 });
            await writeFile(join(evidenceDirectory, 'artifact', path), item, { mode: 0o600 });
          }
          patches.push(buildUnifiedDiff(path, original.toString('utf8'), item?.toString('utf8') ?? ''));
        }
        await writeEvidence(join(evidenceDirectory, 'changes.diff'), patches.join('\n'));
        summary = trace.response;
        await writeEvidence(join(evidenceDirectory, 'agent-response.txt'), summary);
        const maxElapsedMinutes = Math.min(config.maximumRuntimeMinutes, 75);
        estimateGcpSmokeCost(config, Math.ceil((Date.now() - startTime) / 60_000), 1);
        return {
          exitCode, agent: { name: 'OpenCode', version: '2.4.3', model: FREE_MODEL },
          summary, output, changedFiles, artifactDigest, patchChanges,
          verification: { command: 'isolated trusted Python fixture', exitCode: independentExit, output: independentOutput },
          evidence: { directory: evidenceDirectory, vmName, createdAt: new Date(createdAt ?? startTime).toISOString(), runtimeMinutes: Math.ceil((Date.now() - (createdAt ?? startTime)) / 60_000), costEstimateUsd: estimateGcpSmokeCost(config, Math.ceil((Date.now() - (createdAt ?? startTime)) / 60_000), 1), cleanup: { completed: false, rules: createdRules } },
          maxElapsedMinutes,
        } as RunnerResult;
      } catch (error) {
        primaryError = error instanceof Error ? error.message : 'The GCP coding-agent run failed.';
        await writeEvidence(join(evidenceDirectory, 'runner-error.txt'), `${primaryError}\n`).catch(() => undefined);
        throw error;
      } finally {
        if (recorderHeartbeatTimer) clearInterval(recorderHeartbeatTimer);
        if (cleanupHostIdentity && cleanupKnownHostsPath && installedAuditRules.length) {
          const removalRules = [...installedAuditRules].reverse().map((installed) => auditRulePlan.remove[auditRulePlan.install.indexOf(installed)]).filter((rule): rule is string[] => Boolean(rule));
          try {
            const removalBatch = buildAuditRuleBatchCommand(removalRules);
            const removalResult = await vmSshResult(config, vmName, cleanupHostIdentity, cleanupKnownHostsPath, removalBatch.command, { timeoutMs: 30_000 });
            const removedCount = parseInstalledAuditRuleCount(removalResult.stdout, removalRules.length, removalResult.stderr);
            if (removalResult.code !== 0 || removedCount !== removalRules.length) cleanupErrors.push(`Linux Audit rule cleanup stopped after ${removedCount}/${removalRules.length} rules: ${removalResult.stderr.slice(-1000)}`);
          } catch (error) { cleanupErrors.push(`Linux Audit rule cleanup failed: ${error instanceof Error ? error.message : 'unknown error'}`); }
        }
        if (recorderSessionRegistered && !recorderSessionClosed) {
          try { await input.recorder.closeSession(recorderSessionId, { coverageComplete: false, droppedEvents: 1 }); recorderSessionClosed = true; }
          catch (error) { cleanupErrors.push(`Recorder session close failed: ${error instanceof Error ? error.message : 'unknown error'}`); }
        }
        if (createdAt) {
          try {
            if (vmCreateAttempted) {
              const serial = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'get-serial-port-output', vmName, '--zone', config.zone, '--port', '1', '--start', '0']);
              if (serial.code === 0) await writeEvidence(join(evidenceDirectory, 'vm-serial.log'), serial.stdout);
            }
            const preCleanupManifest = await buildEvidenceManifest(evidenceDirectory);
            await writeEvidence(join(evidenceDirectory, 'pre-cleanup-SHA256SUMS'), preCleanupManifest);
            if (!(await verifyEvidenceManifest(evidenceDirectory, preCleanupManifest))) cleanupErrors.push('Evidence retention failed checksum verification before cleanup.');
            else await writeEvidence(join(evidenceDirectory, 'pre-cleanup-verified.txt'), 'Execution and verification evidence was locally exported and SHA-256 checked before VM cleanup.\n');
          } catch (error) { cleanupErrors.push(`Evidence pre-cleanup verification failed: ${error instanceof Error ? error.message : 'unknown error'}`); }
        }
        if (vmCreateAttempted) {
          try {
            const found = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'list', '--filter', `name=${vmName}`, '--format=value(name)']);
            if (found.code !== 0) throw new Error(`Could not confirm the VM inventory before cleanup: ${found.stderr.slice(-1000)}`);
            if (found.stdout.trim()) {
              try {
                const stop = await op('instances', buildStopVmArgs(config.projectId, config.zone, vmName), { timeoutMs: 90_000 });
                if (stop.code !== 0 && !/TERMINATED/i.test(stop.stdout + stop.stderr)) throw new Error(`Stop request failed: ${(stop.stdout + stop.stderr).slice(-1000)}`);
                const stopped = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'describe', vmName, '--zone', config.zone, '--format=value(status)']);
                if (stopped.code !== 0 || stopped.stdout.trim() !== 'TERMINATED') throw new Error(`Stop state was not confirmed: ${(stopped.stdout + stopped.stderr).slice(-1000)}`);
              } catch (error) { cleanupErrors.push(error instanceof Error ? `VM stop could not be confirmed before deletion: ${error.message}` : 'VM stop could not be confirmed before deletion.'); }
              const deletion = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'delete', vmName, '--zone', config.zone, '--delete-disks=all'], { timeoutMs: 90_000 });
              if (deletion.code !== 0) {
                const afterDelete = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'list', '--filter', `name=${vmName}`, '--format=value(name)']);
                if (!isDeleteConfirmedByInventory(deletion, afterDelete)) throw new Error(`Instance deletion could not be confirmed: ${(deletion.stdout + deletion.stderr).slice(-2000)}`);
              }
            }
          } catch (error) { cleanupErrors.push(error instanceof Error ? error.message : 'VM deletion failed.'); }
        }
        for (const name of createdRules.reverse()) {
          try { await checked('firewall-rules', [...gcloudBase(config), 'compute', 'firewall-rules', 'delete', name], { timeoutMs: 30_000 }); }
          catch (error) { cleanupErrors.push(error instanceof Error ? error.message : `Firewall cleanup failed for ${name}.`); }
        }
        if (createdAt) {
          const actualRuntime = Math.min(120, Math.ceil((Date.now() - createdAt) / 60_000));
          const actualCost = estimateGcpSmokeCost(config, actualRuntime, 1);
          await writeEvidence(join(evidenceDirectory, 'vm-lifecycle.json'), `${JSON.stringify({ projectId: config.projectId, zone: config.zone, name: vmName, machineType: config.machineType, vcpu: config.vcpu, memoryGiB: config.memoryGiB, diskSizeGiB: config.diskSizeGiB, diskType: config.diskType, imageFamily: config.imageFamily, serviceAccountAttached: false, gpu: false, createdAt: new Date(createdAt).toISOString(), stoppedAt: new Date().toISOString(), runtimeMinutes: actualRuntime, egressAllowanceGiB: 1, estimatedCostUsd: actualCost, cleanupErrors }, null, 2)}\n`);
        }
        if (createdAt) {
          const state = await op('instances', [...gcloudBase(config), 'compute', 'instances', 'list', '--filter', `name=${vmName}`, '--format=value(name)']);
          const disks = await op('disks', [...gcloudBase(config), 'compute', 'disks', 'list', '--filter', `name~${vmName}`, '--format=value(name)']);
          const snapshots = await op('snapshots', [...gcloudBase(config), 'compute', 'snapshots', 'list', '--filter', `name~${vmName}`, '--format=value(name)']);
          const remainingRules = await op('firewall-rules', [...gcloudBase(config), 'compute', 'firewall-rules', 'list', '--filter', `name~agentseal-m05`, '--format=value(name)']);
          if (state.code === 0 && !state.stdout.trim() && disks.code === 0 && !disks.stdout.trim() && snapshots.code === 0 && !snapshots.stdout.trim() && remainingRules.code === 0 && !remainingRules.stdout.trim()) {
            await writeEvidence(join(evidenceDirectory, 'cleanup-verified.txt'), 'Compute Engine inventory confirms no run-specific VM, disk, or snapshot remains; the project has no agentseal-m05 firewall rules.\n');
          } else cleanupErrors.push('A VM, disk, snapshot, or run firewall resource remains visible after cleanup.');
        }
        await writeEvidence(join(evidenceDirectory, 'cleanup-errors.txt'), cleanupErrors.length ? `${cleanupErrors.join('\n')}\n` : 'None\n');
        running.delete(input.taskId);
        input.signal.removeEventListener('abort', abortParent);
        const manifest = await buildEvidenceManifest(evidenceDirectory);
        await writeEvidence(join(evidenceDirectory, 'SHA256SUMS'), manifest);
        if (!(await verifyEvidenceManifest(evidenceDirectory, manifest))) throw new Error('The exported GCP evidence checksum verification failed.');
        await writeEvidence(join(evidenceDirectory, 'checksums-verified.txt'), 'SHA-256 evidence manifest verified successfully.\n');
        if (cleanupErrors.length) throw new Error(`${primaryError ? `Execution failure: ${primaryError}. ` : ''}GCP smoke cleanup incomplete: ${cleanupErrors.join('; ')}`);
        await import('node:fs/promises').then((fs) => fs.rm(tempRoot, { recursive: true, force: true }));
      }
    },

    async cancel(taskId) {
      const item = running.get(taskId);
      if (!item) return false;
      item.abort?.abort(new Error('The authorized task was cancelled.'));
      if (!item.hostIdentity || !item.knownHostsPath) return true;
      const result = await op('ssh', buildCancelSshArgs(config.projectId, item.vmName, item.hostIdentity, item.knownHostsPath), { timeoutMs: 20_000 });
      return result.code === 0;
    },
  };
}

export async function listSafeFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  const visit = async (path: string) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name === '__pycache__' || entry.name === '.pytest_cache')) continue;
      const child = join(path, entry.name); const rel = relative(root, child).split(sep).join('/');
      validateStagedFilePath(rel);
      if (entry.isSymbolicLink()) throw new Error('The agent output contains an unsafe symbolic link.');
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) results.push(rel);
      else throw new Error('The agent output contains a non-regular filesystem object.');
    }
  };
  await visit(root);
  return results.sort();
}

async function buildEvidenceManifest(directory: string): Promise<string> {
  const files: string[] = [];
  const visit = async (path: string) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const absolute = join(path, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Evidence export contains a symbolic link.');
      if (entry.isDirectory()) await visit(absolute); else if (entry.isFile() && entry.name !== 'SHA256SUMS' && entry.name !== 'checksums-verified.txt') files.push(absolute);
    }
  };
  await visit(directory);
  const lines: string[] = [];
  for (const file of files.sort()) lines.push(`${sha256(await readFile(file))}  ${relative(directory, file).split(sep).join('/')}`);
  return `${lines.join('\n')}\n`;
}

export async function verifyEvidenceManifest(directory: string, manifest: string): Promise<boolean> {
  if (!manifest.trim()) return true;
  for (const line of manifest.trim().split('\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match) return false;
    const safe = validateStagedFilePath(match[2]!);
    const path = resolve(directory, safe);
    if (!path.startsWith(`${resolve(directory)}${sep}`)) return false;
    if (sha256(await readFile(path)) !== match[1]) return false;
  }
  return true;
}
