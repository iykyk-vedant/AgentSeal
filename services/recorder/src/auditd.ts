import { createHash } from 'node:crypto';
import type { RecorderEventInput } from './index.js';

interface AuditLine { type: string; fields: Record<string, string>; }
interface AuditGroup { serial: string; records: AuditLine[]; }

function parseFields(line: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const pattern = /([A-Za-z0-9_]+)=("(?:\\.|[^"\\])*"|[^\s]+)/g;
  for (const match of line.matchAll(pattern)) {
    const raw = match[2]!;
    fields[match[1]!] = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(["\\])/g, '$1') : raw;
  }
  return fields;
}

function readRecord(line: string): { groupId: string; record: AuditLine } | undefined {
  const type = line.match(/^type=([A-Z_]+)/)?.[1];
  const groupId = line.match(/\bmsg=audit\(([^)]+)\):/)?.[1];
  if (!type || !groupId) return undefined;
  return { groupId, record: { type, fields: parseFields(line) } };
}

function syscallName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const byName = value.toLowerCase().replaceAll('-', '_');
  if (/^(execve|execveat|open|openat|openat2|creat|unlink|unlinkat|rename|renameat|renameat2|connect)$/.test(byName)) return byName;
  const x64: Record<string, string> = {
    '2': 'open', '42': 'connect', '59': 'execve', '82': 'rename', '85': 'creat', '87': 'unlink',
    '257': 'openat', '263': 'unlinkat', '264': 'renameat', '316': 'renameat2', '322': 'execveat', '437': 'openat2',
  };
  return x64[value];
}

function digest(value: string): string { return createHash('sha256').update(`agentseal:audit-value:v1\0${value}`).digest('hex'); }

export function parseAuditdRecords(lines: string[], scope: {
  ruleKey: string;
  cgroupPrefix: string;
  cgroupForPid(pid: number): string | undefined;
}): RecorderEventInput[] {
  if (!/^agentseal-[A-Za-z0-9_-]{1,64}$/.test(scope.ruleKey) || !scope.cgroupPrefix.startsWith('/')) throw new Error('Invalid Linux Audit task scope.');
  const groups = new Map<string, AuditGroup>();
  for (const line of lines) {
    const parsed = readRecord(line);
    if (!parsed) continue;
    let group = groups.get(parsed.groupId);
    if (!group) { group = { serial: parsed.groupId, records: [] }; groups.set(parsed.groupId, group); }
    group.records.push(parsed.record);
  }
  const events: RecorderEventInput[] = [];
  for (const group of groups.values()) {
    const syscall = group.records.find((record) => record.type === 'SYSCALL');
    if (!syscall || syscall.fields.key !== scope.ruleKey) continue;
    const pid = Number(syscall.fields.pid);
    if (!Number.isSafeInteger(pid) || pid < 0) continue;
    const cgroup = syscall.fields.cgroup ?? scope.cgroupForPid(pid);
    if (!cgroup || !(cgroup === scope.cgroupPrefix || cgroup.startsWith(`${scope.cgroupPrefix}/`))) continue;
    const call = syscallName(syscall.fields.syscall);
    const success = syscall.fields.success;
    const result = success === 'yes' ? 'success' : success === 'no' ? 'failure' : 'unknown';
    const paths = group.records.filter((record) => record.type === 'PATH').map((record) => record.fields).filter((fields) => fields.name && fields.name !== '(null)');
    const sourcePath = paths.find((path) => path.nametype === 'DELETE')?.name ?? paths[0]?.name;
    const destinationPath = paths.find((path) => path.nametype === 'CREATE' || path.nametype === 'NORMAL' && path.item === '1')?.name;
    const execve = call === 'execve' || call === 'execveat';
    const unlink = call === 'unlink' || call === 'unlinkat' || paths.some((path) => path.nametype === 'DELETE');
    const rename = call === 'rename' || call === 'renameat' || call === 'renameat2';
    const connect = call === 'connect';
    let kind: RecorderEventInput['kind'] | undefined;
    if (execve) kind = 'process.exec';
    else if (rename && sourcePath && destinationPath) kind = 'file.rename';
    else if (unlink) kind = 'file.delete';
    else if (connect) kind = 'network.connect';
    else if (call === 'creat' || (call === 'open' || call === 'openat') && isWriteOpen(call, syscall.fields)) kind = 'file.write';
    else if (paths.some((path) => path.nametype === 'CREATE')) kind = 'file.write';
    if (!kind) continue;

    const args = group.records.filter((record) => record.type === 'EXECVE').flatMap((record) => Object.entries(record.fields)
      .filter(([key]) => /^a\d+$/.test(key)).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1))).map(([, value]) => value));
    const address = group.records.find((record) => record.type === 'SOCKADDR')?.fields.saddr;
    const executable = syscall.fields.exe;
    const path = kind === 'file.rename' ? sourcePath : sourcePath;
    events.push({
      kind, pid, cgroup,
      ...(executable ? { executable } : {}), ...(args.length ? { argvDigest: digest(JSON.stringify(args)) } : {}),
      ...(path ? { path, pathDigest: digest(path) } : {}),
      ...(destinationPath && kind === 'file.rename' ? { destinationDigest: digest(destinationPath) } : {}),
      ...(address && kind === 'network.connect' ? { destinationDigest: digest(address) } : {}),
      ...(kind === 'network.connect' ? { protocol: 'socket' } : {}), result,
    });
  }
  return events;
}

const scopedSyscalls = 'execve,execveat,creat,unlink,unlinkat,rename,renameat,renameat2,connect';

export function buildAuditRulePlan(ruleKey: string): { install: string[][]; remove: string[][] } {
  if (!/^agentseal-[A-Za-z0-9_-]{1,20}$/.test(ruleKey) || Buffer.byteLength(ruleKey, 'utf8') > 31) throw new Error('Invalid Linux Audit rule key.');
  const install: string[][] = [];
  const remove: string[][] = [];
  for (const arch of ['b64', 'b32']) {
    for (const [syscalls, flags] of [[scopedSyscalls, undefined], ['open', 'a1&0x243'], ['openat', 'a2&0x243']] as const) {
      const args = ['-a', 'always,exit', '-F', `arch=${arch}`, '-S', syscalls, '-F', 'uid=10001', ...(flags ? ['-F', flags] : []), '-k', ruleKey];
      install.push(args);
      remove.push(['-d', ...args.slice(1)]);
    }
  }
  return { install, remove };
}

export async function applyAuditRulePlan(plan: { install: string[][]; remove: string[][] }, run: (args: string[]) => Promise<{ code: number; stderr: string }>): Promise<() => Promise<void>> {
  const installed: string[][] = [];
  try {
    for (const args of plan.install) {
      const result = await run([...args]);
      if (result.code !== 0) throw new Error(`Linux Audit rule installation failed: ${result.stderr.slice(-400)}`);
      installed.push(args);
    }
  } catch (error) {
    for (const args of [...installed].reverse()) await run(plan.remove[plan.install.indexOf(args)]!).catch(() => undefined);
    throw error;
  }
  let removed = false;
  return async () => {
    if (removed) return;
    removed = true;
    const failures: string[] = [];
    for (const args of [...plan.remove].reverse()) {
      const result = await run([...args]);
      if (result.code !== 0) failures.push(result.stderr.slice(-400));
    }
    if (failures.length) throw new Error(`Linux Audit rule cleanup failed: ${failures.join('; ')}`);
  };
}

function isWriteOpen(call: 'open' | 'openat', fields: Record<string, string>): boolean {
  const flags = call === 'open' ? fields.a1 : fields.a2;
  if (!flags) return false;
  const symbolic = flags.toUpperCase();
  if (symbolic.includes('O_WRONLY') || symbolic.includes('O_RDWR') || symbolic.includes('O_CREAT') || symbolic.includes('O_TRUNC')) return true;
  if (!/^(?:0x)?[0-9a-f]+$/i.test(flags)) return false;
  const parsed = Number.parseInt(flags.replace(/^0x/i, ''), 16);
  return Number.isFinite(parsed) && (parsed & (1 | 2 | 64 | 512)) !== 0;
}
