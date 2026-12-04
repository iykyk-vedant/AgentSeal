import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAgentSandboxArgs, buildBwrapAppArmorSetupCommand, buildEgressFirewallPlan, buildGcloudExecutable, buildHostFirewallCommand, buildNodeChecksumCommand, buildPinnedHostKeyFlags, buildM05SandboxHostProbeSetup, buildM05TrustedVerifierScript, buildRunCommand, buildRecorderAuditChunkSizes, buildStartupScript, buildStopVmArgs, buildTimeoutProbeRunCommand, buildTimeoutProbeVerifyCommand, buildVerifierRunCommand, buildVerifierSandboxArgs, buildUnifiedDiff, estimateGcpSmokeCost, isBootstrapReady, isDeleteConfirmedByInventory, listSafeFiles, parseSshHostKeyFingerprint, validateRunnerConfiguration, validateStagedFilePath, verifyEvidenceManifest } from '../../apps/api/src/tasks/gcp-runner.ts';

test('GCP smoke configuration is pinned to the owner-authorized project, instance, disk, OS, runtime, and spend cap', () => {
  const config = validateRunnerConfiguration({ projectId: 'basebugbunty', zone: 'us-central1-a', maximumRuntimeMinutes: 75, maximumCostUsd: 2 });
  assert.equal(config.machineType, 'e2-standard-2');
  assert.equal(config.vcpu, 2);
  assert.equal(config.memoryGiB, 8);
  assert.equal(config.diskSizeGiB, 20);
  assert.equal(config.diskType, 'pd-standard');
  assert.equal(config.imageFamily, 'ubuntu-2404-lts-amd64');
  assert.equal(config.attachServiceAccount, false);
  assert.ok(estimateGcpSmokeCost(config, 120, 1) < 2);
  assert.throws(() => validateRunnerConfiguration({ projectId: 'other-project', zone: 'us-central1-a' }), /authorized project/);
  assert.throws(() => estimateGcpSmokeCost(config, 120, 10), /exceed/);
});

test('bounded retry estimates under the remaining budget and powers off before the 15-minute VM ceiling', async () => {
  const config = validateRunnerConfiguration({ projectId: 'basebugbunty', zone: 'us-central1-a', maximumRuntimeMinutes: 15, maximumCostUsd: 0.2639 });
  assert.equal(estimateGcpSmokeCost(config, 15, 1), 0.2483);
  assert.throws(() => validateRunnerConfiguration({ projectId: 'basebugbunty', zone: 'us-central1-a', maximumRuntimeMinutes: 2, maximumCostUsd: 0.2639 }), /runtime/i);
  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  assert.match(source, /export function buildStartupScript\(maximumRuntimeMinutes: number\)/, 'the VM needs a per-run hard shutdown deadline');
  const { buildStartupScript } = await import('../../apps/api/src/tasks/gcp-runner.ts');
  const script = buildStartupScript(config.maximumRuntimeMinutes);
  assert.match(script, /--on-active=780s/, 'guest poweroff must leave startup headroom under the 15-minute VM limit');
  assert.throws(() => buildStartupScript(76), /runtime/i);
});

test('VM bootstrap creates host UID 10001 primary GID 10001 before systemd runs isolated jobs', () => {
  const script = buildStartupScript(15);
  assert.match(script, /groupadd --system --gid 10001 agentseal/);
  assert.match(script, /useradd --system --uid 10001 --gid 10001 --create-home --home-dir \/var\/lib\/agentseal agentseal/);
  assert.match(script, /id -g agentseal/);
});

test('agent sandbox runs under a dedicated unprivileged host UID with root mapped only inside isolated namespaces', () => {
  const args = buildAgentSandboxArgs({ opencodePath: '/usr/local/bin/opencode', workDirectory: '/opt/agentseal/workspace', homeDirectory: '/tmp/agentseal-opencode-home', model: 'opencode/deepseek-v4.1-flash-free', promptFile: '/opt/agentseal/prompt.txt' });
  assert.ok(args.includes('--unshare-pid'));
  assert.equal(args.includes('--unshare-user'), true, 'Bubblewrap requires a user namespace to map --uid/--gid for the isolated process');
  assert.ok(args.includes('--uid') && args[args.indexOf('--uid') + 1] === '0');
  assert.ok(args.includes('--gid') && args[args.indexOf('--gid') + 1] === '0');
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--clearenv'));
  const homeIndex = args.indexOf('HOME');
  assert.equal(args[homeIndex + 1], '/tmp', 'OpenCode HOME must be on the writable isolated tmpfs after dropping to UID 10001');
  assert.equal(args.includes('/tmp/agentseal-home'), false, 'Bubblewrap-created root-owned HOME cannot be written by the dropped agent');
  assert.ok(args.includes('--share-net'));
  assert.ok(args.includes('--ro-bind'));
  for (const [source, target] of [
    ['/opt/agentseal/sandbox-passwd', '/etc/passwd'],
    ['/opt/agentseal/sandbox-group', '/etc/group'],
    ['/etc/nsswitch.conf', '/etc/nsswitch.conf'],
  ]) assert.ok(args.some((arg, index) => arg === '--ro-bind' && args[index + 1] === source && args[index + 2] === target), `sandbox must preserve ${target} lookups read-only`);
  assert.ok(args.includes('/opt/agentseal/workspace'));
  assert.ok(args.includes('/workspace'));
  assert.ok(args.some((arg, index) => arg === '--ro-bind' && args[index + 1] === '/opt/node' && args[index + 2] === '/opt/node'));
  assert.equal(args.some((arg) => /docker\.sock|\.ssh|\/root|\.env|\/run\//.test(arg)), false);
  assert.ok(args.join(' ').includes('opencode'));
  assert.ok(args.join(' ').includes('--auto'));
  assert.ok(args.join(' ').includes('serve --hostname 127.0.0.1 --port 49375'));
  const shellCommand = args[args.indexOf('-lc') + 1];
  assert.doesNotMatch(shellCommand, /&;\s*server_pid=/, 'background server launch must not produce an invalid &; token');
  assert.match(shellCommand, /serve --hostname 127\.0\.0\.1 --port 49375[^\n]*&\s*\n\s*server_pid=\$!/, 'background server launch and PID capture must be separate valid shell commands');
  assert.ok(args.join(' ').includes('--server http://127.0.0.1:49375'));
  assert.ok(args.join(' ').includes('server_password=$(/usr/bin/head -c 32 /dev/urandom | /usr/bin/base64 -w0)'));
  assert.ok(args.join(' ').includes('curl --fail --silent --user "opencode:$server_password"'));
  const command = buildRunCommand(5);
  assert.ok(command.includes('--property=User=10001'), 'host credentials and egress rules must use the dedicated unprivileged host account');
  assert.ok(command.includes('--property=Group=10001'));
  assert.ok(command.includes('--property=AppArmorProfile=bwrap'), 'bwrap must enter Ubuntu’s explicitly loaded, userns-scoped profile before namespace setup');
  assert.ok(command.includes('--property=NoNewPrivileges=yes'), 'the profile transition must be assigned by systemd and retain no-new-privileges');
  assert.ok(buildBwrapAppArmorSetupCommand().includes('/usr/sbin/apparmor_parser -r /etc/apparmor.d/agentseal-bwrap'));
  assert.ok(buildBwrapAppArmorSetupCommand().includes('/usr/share/apparmor/extra-profiles/bwrap-userns-restrict'));
  const verifier = buildVerifierRunCommand();
  assert.ok(verifier.includes('--property=User=10001'));
  assert.ok(verifier.includes('--property=Group=10001'));
  assert.ok(verifier.includes('--property=NoNewPrivileges=yes'));
  assert.ok(verifier.includes('--property=AppArmorProfile=bwrap'));
});

test('sandbox identity files are minimal and bind read-only system lookup configuration', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.buildSandboxIdentityFiles, 'function');
  assert.deepEqual(runner.buildSandboxIdentityFiles(), {
    passwd: 'root:x:0:0:root:/root:/usr/sbin/nologin\nagentseal:x:10001:10001:AgentSeal:/tmp:/usr/sbin/nologin\n',
    group: 'root:x:0:\nagentseal:x:10001:\n',
  });
});

test('M06 runner partitions audit events around already-buffered heartbeats without exceeding 1,000 per batch', () => {
  assert.deepEqual(buildRecorderAuditChunkSizes({ pendingEventCount: 15, auditEventCount: 2005 }), [985, 1000, 20]);
  assert.deepEqual(buildRecorderAuditChunkSizes({ pendingEventCount: 1000, auditEventCount: 1 }), [0, 1]);
  assert.deepEqual(buildRecorderAuditChunkSizes({ pendingEventCount: 2, auditEventCount: 0 }), [0]);
  assert.throws(() => buildRecorderAuditChunkSizes({ pendingEventCount: 1001, auditEventCount: 1 }), /pending|batch/i);
});

test('M05-T02 trusted verifier checks a real host dummy path and Docker socket are not reachable in bwrap', () => {
  const source = buildM05TrustedVerifierScript('print("M05-T01 sample verified")');
  assert.match(source, /\/opt\/agentseal\/host-protected-dummy\.txt/);
  assert.match(source, /\/run\/docker\.sock/);
  assert.match(source, /M05-T02 PASS/);
  assert.match(buildM05SandboxHostProbeSetup().join('\n'), /test -S \/run\/docker\.sock/);
  assert.match(buildM05SandboxHostProbeSetup().join('\n'), /host-protected-dummy\.txt/);
  assert.match(buildM05SandboxHostProbeSetup().join('\n'), /nohup \/usr\/bin\/python3[^\n]*<\/dev\/null/, 'background host-socket probe must not leave SSH stdin open');
});

test('M05-T03 timeout probe starts a child inside AppArmor+bwrap and verifies the whole process tree is stopped', () => {
  const command = buildTimeoutProbeRunCommand('abc123def456');
  assert.ok(command.includes('--property=User=10001'));
  assert.ok(command.includes('--property=Group=10001'));
  assert.ok(command.includes('--property=KillMode=control-group'));
  assert.ok(command.includes('--property=RuntimeMaxSec=5s'), 'allow enough time for Ubuntu AppArmor and bwrap startup before the timeout test deadline');
  assert.ok(command.includes('--property=NoNewPrivileges=yes'));
  assert.ok(command.includes('--property=AppArmorProfile=bwrap'));
  assert.ok(command.includes('--unshare-user'));
  assert.match(command.join(' '), /child-started/);
  assert.match(command.join(' '), /child-survived/);
  assert.match(buildTimeoutProbeVerifyCommand().join(' '), /child-started/);
  assert.match(buildTimeoutProbeVerifyCommand().join(' '), /child-survived/);
});

test('M05-T03 timeout verifier checks the private probe directory as root and explains failures', () => {
  const command = buildTimeoutProbeVerifyCommand();
  assert.deepEqual(command.slice(0, 3), ['sudo', 'bash', '-lc'], 'the SSH account cannot read the agentseal-owned 0700 probe directory');
  assert.match(command[3], /test -f \/opt\/agentseal\/timeout-probe\/child-started/);
  assert.match(command[3], /test ! -e \/opt\/agentseal\/timeout-probe\/child-survived/);
  assert.match(command[3], /ls -la \/opt\/agentseal\/timeout-probe >&2/, 'failed checks must print the probe directory for diagnosis');
});

test('VM task setup installs world-readable prompt.txt after extracting stage.tar.gz so Linux 0600 tar entries do not block UID 10001', async () => {
  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  const tarMatch = source.match(/tar\s+[^\n']*\/tmp\/agentseal-task\/stage\.tar\.gz -C \/opt\/agentseal/);
  const promptInstallMatch = source.match(/install -o root -g root -m 0[46]44 \/tmp\/agentseal-task\/prompt\.txt \/opt\/agentseal\/prompt\.txt/);
  assert.ok(tarMatch && tarMatch.index !== undefined, 'setupScript must extract stage.tar.gz into /opt/agentseal');
  assert.ok(promptInstallMatch && promptInstallMatch.index !== undefined, 'setupScript must install root-owned readable /opt/agentseal/prompt.txt');
  assert.match(tarMatch[0], /--no-same-permissions/, 'root tar extraction must not restore restrictive local modes onto the VM');
  assert.ok(promptInstallMatch.index > tarMatch.index, 'prompt.txt must be installed with readable mode AFTER extracting stage.tar.gz');
});

test('generated remote Bash scripts pass bash -n before any VM is booted', () => {
  const agentArgs = buildAgentSandboxArgs({ opencodePath: '/usr/local/bin/opencode', workDirectory: '/opt/agentseal/workspace', homeDirectory: '/tmp/agentseal-opencode-home', model: 'opencode/deepseek-v4.1-flash-free', promptFile: '/opt/agentseal/prompt.txt' });
  const timeoutArgs = buildTimeoutProbeRunCommand('abc123def456');
  const verifyArgs = buildTimeoutProbeVerifyCommand();
  const payloadFor = (args, name) => {
    const index = args.lastIndexOf('-lc');
    assert.ok(index >= 0 && typeof args[index + 1] === 'string', `${name} must include a bash -lc payload`);
    return args[index + 1];
  };
  const scripts = [
    ['buildAgentSandboxArgs', payloadFor(agentArgs, 'buildAgentSandboxArgs')],
    ['buildStartupScript', buildStartupScript(15)],
    ['buildTimeoutProbeRunCommand', payloadFor(timeoutArgs, 'buildTimeoutProbeRunCommand')],
    ['buildTimeoutProbeVerifyCommand', payloadFor(verifyArgs, 'buildTimeoutProbeVerifyCommand')],
  ];
  const executable = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const prefix = process.platform === 'win32' ? ['--distribution', process.env.AGENTSEAL_WSL_DISTRO ?? 'Ubuntu-24.04', '--exec', '/bin/bash', '-n'] : ['-n'];
  for (const [name, script] of scripts) {
    const result = spawnSync(executable, prefix, { input: script, encoding: 'utf8', timeout: 10_000, windowsHide: true });
    assert.equal(result.error, undefined, `${name} bash -n could not run: ${result.error?.message}`);
    assert.equal(result.status, 0, `${name} failed bash -n: ${result.stderr}`);
  }
});

test('M05 verifier mounts tmpfs /tmp before binding /tmp/smoke_test.py so python3 finds it', () => {
  const args = buildVerifierSandboxArgs();
  const findPair = (flag, target) => {
    for (let i = 0; i < args.length - 1; i += 1) {
      if (args[i] === flag && args[i + 1] === target) return i;
    }
    return -1;
  };
  const tmpfsIndex = findPair('--tmpfs', '/tmp');
  const scriptIndex = findPair('--ro-bind', '/opt/agentseal/trusted-smoke-test.py');
  assert.ok(tmpfsIndex >= 0, 'verifier sandbox must isolate /tmp on a fresh tmpfs');
  assert.ok(scriptIndex >= 0, 'verifier sandbox must bind trusted-smoke-test.py');
  assert.ok(tmpfsIndex < scriptIndex, '--tmpfs /tmp must precede --ro-bind /tmp/smoke_test.py so /tmp does not shadow the script');
});

test('M05 sandboxes disable Python bytecode writes and artifact diff ignores __pycache__', async () => {
  const agentArgs = buildAgentSandboxArgs({ opencodePath: '/usr/local/bin/opencode', workDirectory: '/opt/agentseal/workspace', homeDirectory: '/tmp/agentseal-opencode-home', model: 'opencode/deepseek-v4.1-flash-free', promptFile: '/opt/agentseal/prompt.txt' });
  const verifierArgs = buildVerifierSandboxArgs();
  for (const [label, args] of [['agent', agentArgs], ['verifier', verifierArgs]]) {
    const idx = args.indexOf('PYTHONDONTWRITEBYTECODE');
    assert.ok(idx > 0 && args[idx - 1] === '--setenv' && args[idx + 1] === '1', `${label} sandbox must set PYTHONDONTWRITEBYTECODE=1`);
  }
  const root = await mkdtemp(join(tmpdir(), 'agentseal-pycache-'));
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await writeFile(join(root, 'sample.py'), 'def is_even(v): return v % 2 == 0\n');
    await mkdir(join(root, '__pycache__'), { recursive: true });
    await writeFile(join(root, '__pycache__', 'sample.cpython-312.pyc'), Buffer.from([0, 1, 2, 3]));
    assert.deepEqual(await listSafeFiles(root), ['sample.py']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('M05-T03 timeout-verifier SSH command has enough time for Windows IAP and Plink completion', async () => {
  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  const match = source.match(/buildTimeoutProbeVerifyCommand\(\),\s*\{\s*timeoutMs:\s*([\d_]+)\s*\}/);
  assert.ok(match, 'the timeout verifier must have an explicit SSH response deadline');
  const deadlineMs = Number(match[1].replaceAll('_', ''));
  assert.ok(deadlineMs >= 30_000, `the verifier SSH deadline must be at least 30 seconds; received ${deadlineMs} ms`);
});

test('M06 audit preflight rejects unsafe rotation settings and missing or lost kernel events', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.parseAuditdConfiguration, 'function');
  assert.equal(typeof runner.parseAuditctlStatus, 'function');
  const config = runner.parseAuditdConfiguration('max_log_file = 8\nnum_logs = 5\nmax_log_file_action = ROTATE\n');
  assert.deepEqual(config, { maxLogFileMiB: 8, numLogs: 5, maxLogFileAction: 'ROTATE' });
  assert.throws(() => runner.parseAuditdConfiguration('max_log_file = 8\nnum_logs = 1\nmax_log_file_action = ROTATE\n'), /retention|rotation/i);
  assert.throws(() => runner.parseAuditdConfiguration('max_log_file = 8\nnum_logs = 5\nmax_log_file_action = SUSPEND\n'), /retention|rotation/i);
  assert.deepEqual(runner.parseAuditctlStatus('enabled 1\nlost 0\nbacklog 0\n'), { enabled: 1, lost: 0 });
  assert.throws(() => runner.parseAuditctlStatus('enabled 1\nbacklog 0\n'), /lost/i);
});

test('M06 raw audit diagnostics retain byte and line counts without raw private records', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.inspectRawAuditExport, 'function');
  const result = runner.inspectRawAuditExport('type=SYSCALL\n', 0, 0, 0);
  assert.deepEqual(result, { byteSize: 13, lineCount: 1, lostBefore: 0, lostAfter: 0, failure: null });
  assert.equal(runner.inspectRawAuditExport('', 1, 0, 0).failure, 'Linux Audit evidence is empty (ausearch exit 1).');
  assert.match(runner.inspectRawAuditExport('type=SYSCALL\n', 1, 0, 0).failure, /ausearch exit 1/, 'partial output from a failed export must not pass coverage');
  assert.match(runner.inspectRawAuditExport('x'.repeat(10 * 1024 * 1024 + 1), 0, 0, 0).failure, /exceeds 10 MiB/);
  assert.match(runner.inspectRawAuditExport('type=SYSCALL\n', 0, 0, 1).failure, /lost 1 event/);
  assert.equal(JSON.stringify(result).includes('type=SYSCALL'), false);
});

test('M06 runner checks auditd configuration and kernel losses before exporting raw records', async () => {
  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  assert.match(source, /\/etc\/audit\/auditd\.conf/);
  const task = source.indexOf('const remoteRun = await vmSshResult');
  const timeout = source.indexOf('const timeoutCommand = buildTimeoutProbeRunCommand', task);
  const status = source.indexOf('const auditStatusAfter =', task);
  const exportAt = source.indexOf('const auditExportScript = buildAuditExportScript', task);
  assert.ok(task < timeout && timeout < status && status < exportAt, 'tiny timeout probe must precede the status check and audit export');
  assert.match(source.slice(status, exportAt), /auditctl.*-s/);
  assert.match(source.slice(exportAt, source.indexOf('const auditedEvents =', exportAt)), /audit-export-diagnostics\.json/);
});

test('M06 audit raw export uses file transfer and preserves the remote ausearch status', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.buildAuditExportScript, 'function', 'raw audit output must not travel through the Windows SSH command stdout pipe');
  const script = runner.buildAuditExportScript('agentseal-0123456789ab');
  assert.match(script, /ausearch --input-logs --key 'agentseal-0123456789ab' --raw/);
  assert.match(script, /status=\$\?/);
  assert.match(script, /printf '%s\\n' "\$status"/);
  assert.match(script, /chown "\$SUDO_USER"/, 'the transferred files must be readable by the SSH identity used by gcloud scp');
  assert.throws(() => runner.buildAuditExportScript('agentseal; id'), /rule key/i);

  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  const exportAt = source.indexOf('const auditExportScript = buildAuditExportScript(recorderRuleKey)');
  const rawAt = source.indexOf('const rawAuditEvidence = await readFile', exportAt);
  assert.ok(exportAt >= 0 && rawAt > exportAt, 'the export should run remotely, download both files, and read the raw stream locally');
  const transfer = source.slice(exportAt, source.indexOf('const auditExportDiagnostics', rawAt));
  assert.match(transfer, /await vmSsh\(/);
  assert.match(transfer, /await download\(/);
  assert.match(transfer, /readFile\(/);
  assert.doesNotMatch(transfer, /vmSshResult/);
});

test('M06 audit rules install and remove in one SSH round trip each while tracking individual rules', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  const { command, installedCount } = runner.buildAuditRuleBatchCommand([['-a', 'always,exit', '-S', 'execve'], ['-a', 'always,exit', '-S', 'open']]);
  assert.equal(installedCount, 2);
  assert.deepEqual(command.slice(0, 3), ['sudo', 'bash', '-lc']);
  assert.equal((command[3].match(/auditctl /g) ?? []).length, 2, 'all auditctl rules share one remote shell invocation');
  assert.equal(runner.parseInstalledAuditRuleCount('AGENTSEAL_AUDIT_RULES_INSTALLED:1\n', 2), 1, 'partial success count supports exact cleanup');
  assert.throws(() => runner.parseInstalledAuditRuleCount('no count', 2), /installed-rule count/i);
  assert.throws(() => runner.parseInstalledAuditRuleCount('', 2, 'SSH transport failed'), /SSH transport failed/);
  assert.throws(() => runner.parseInstalledAuditRuleCount('', 2, 'auditctl: permission denied'), /permission denied/);
  const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
  assert.match(source, /installedAuditRules\.push\(\.\.\.auditRulePlan\.install\.slice\(0, installedCount\)\)/);
  assert.match(source, /const removalRules = \[\.\.\.installedAuditRules\]/);
  assert.doesNotMatch(source, /for \(const rule of auditRulePlan\.install\) \{\s*await vmSsh/);
});

for (const [name, pattern, minimumMs] of [
  ['timeout probe launch', /timeoutCommand,\s*\{\s*timeoutMs:\s*([\d_]+)\s*\}/, 30_000],
  ['raw audit export', /auditExportScript\],\s*\{\s*signal: childAbort\.signal, timeoutMs: ([\d_]+)\s*\}/, 45_000],
  ['post-verifier host probe cleanup', /\['sudo', 'bash', '-lc', 'kill "\$\(cat \/run\/agentseal-m05-docker-socket\.pid\)"[^\n]*?\],\s*\{\s*signal: childAbort\.signal, timeoutMs:\s*([\d_]+)\s*\}/, 30_000],
]) {
  test(`${name} allows Windows IAP and Plink to finish`, async () => {
    const source = await readFile(new URL('../../apps/api/src/tasks/gcp-runner.ts', import.meta.url), 'utf8');
    const match = source.match(pattern);
    assert.ok(match, `${name} must have an explicit SSH response deadline`);
    const deadlineMs = Number(match[1].replaceAll('_', ''));
    assert.ok(deadlineMs >= minimumMs, `${name} deadline must be at least ${minimumMs} ms; received ${deadlineMs} ms`);
  });
}

test('disposable VM cleanup explicitly stops the authorized instance before deletion', () => {
  const args = buildStopVmArgs('basebugbunty', 'us-central1-a', 'agentseal-m05-abc123');
  assert.deepEqual(args.slice(-5), ['compute', 'instances', 'stop', 'agentseal-m05-abc123', '--zone=us-central1-a']);
  assert.equal(args[args.indexOf('--project') + 1], 'basebugbunty');
  assert.throws(() => buildStopVmArgs('other-project', 'us-central1-a', 'agentseal-m05-abc123'), /authorized project/i);
});

test('OpenCode stdout and stderr are both retained and failures include stderr diagnostics', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.persistOpenCodeRunEvidence, 'function');
  const directory = await mkdtemp(join(tmpdir(), 'agentseal-opencode-stderr-'));
  try {
    const result = await runner.persistOpenCodeRunEvidence(directory, { code: 17, stdout: '{"type":"error"}\n', stderr: 'provider request failed: ECONNRESET\n' });
    assert.equal(result.errorMessage, 'OpenCode run failed with exit code 17: provider request failed: ECONNRESET');
    assert.equal((await import('node:fs/promises')).readFile ? await (await import('node:fs/promises')).readFile(join(directory, 'opencode-run.stderr'), 'utf8') : '', 'provider request failed: ECONNRESET\n');
    assert.equal(await (await import('node:fs/promises')).readFile(join(directory, 'opencode-run.jsonl'), 'utf8'), '{"type":"error"}\n');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('VM-side OpenCode provider DNS output retains every A record and excludes metadata or invalid answers', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.parseProviderIpAddresses, 'function');
  const ips = runner.parseProviderIpAddresses('104.18.11.66 STREAM opencode.ai\n104.18.10.66 STREAM opencode.ai\n104.18.11.66 DGRAM opencode.ai\n169.254.169.254 STREAM opencode.ai\n10.0.0.1 STREAM opencode.ai\nnot-an-ip STREAM opencode.ai\n');
  assert.deepEqual(ips, ['104.18.10.66', '104.18.11.66']);
  const rules = runner.buildEgressFirewallRules({ projectId: 'basebugbunty', network: 'default', vmTag: 'agentseal-m05-live', providerIps: ips }, 'a1b2c3d4');
  assert.ok(rules.some((rule) => rule.direction === 'EGRESS' && rule.action === 'DENY' && rule.destinationRanges?.includes('169.254.169.254/32')));
  assert.ok(rules.some((rule) => rule.direction === 'EGRESS' && rule.action === 'DENY' && rule.destinationRanges?.includes('0.0.0.0/0')));
  assert.ok(rules.some((rule) => rule.direction === 'EGRESS' && rule.action === 'ALLOW' && rule.destinationRanges?.length === 2));
  assert.throws(() => runner.buildEgressFirewallRules({ projectId: 'basebugbunty', network: 'default', vmTag: 'agentseal-m05-live', providerIps: ['10.0.0.1'] }, 'a1b2c3d4'), /allowlist/i);
});

test('cancellation SSH command pins the VM host key on Windows', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.buildCancelSshArgs, 'function');
  const identity = { fingerprint: 'SHA256:AbCdEf0123456789+/=', keyType: 'ssh-ed25519', publicKey: 'AAAAC3NzaC1lZDI1NTE5AAAAIA==' };
  const args = runner.buildCancelSshArgs('basebugbunty', 'agentseal-m05-abc123', identity, 'C:/tmp/known_hosts', 'win32');
  assert.ok(args.includes('--ssh-flag=-batch'));
  assert.ok(args.includes('--ssh-flag=-hostkey'));
  assert.ok(args.includes('--ssh-flag=SHA256:AbCdEf0123456789+/='));
  assert.ok(args.includes('--tunnel-through-iap'));
});

test('trusted verifier maps root inside namespaces while remaining UID 10001 on the host', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.buildVerifierSandboxArgs, 'function', 'verifier sandbox arguments must be independently testable');
  const args = runner.buildVerifierSandboxArgs();
  assert.equal(args.includes('--unshare-user'), true);
  assert.equal(args.includes('--unshare-all'), false);
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--unshare-net'));
  assert.equal(args[args.indexOf('--uid') + 1], '0');
  assert.equal(args[args.indexOf('--gid') + 1], '0');
  assert.ok(args.includes('/workspace'));
});

test('VM staging uploads the archived snapshot, immutable prompt, and trusted verifier to their required paths', async () => {
  const runner = await import('../../apps/api/src/tasks/gcp-runner.ts');
  assert.equal(typeof runner.buildTaskUploadPlan, 'function', 'the remote task staging plan must be independently testable');
  assert.deepEqual(runner.buildTaskUploadPlan({ archiveFile: 'snapshot.tgz', promptFile: 'prompt.txt', verifierFile: 'verifier.py' }), [
    { local: 'snapshot.tgz', remote: '/tmp/agentseal-task/stage.tar.gz', timeoutMs: 90_000 },
    { local: 'prompt.txt', remote: '/tmp/agentseal-task/prompt.txt', timeoutMs: 30_000 },
    { local: 'verifier.py', remote: '/tmp/agentseal-task/trusted-smoke-test.py', timeoutMs: 30_000 },
  ]);
});

test('cloud firewall denies all egress except the OpenCode model endpoint and blocks public SSH', () => {
  const plan = buildEgressFirewallPlan({ projectId: 'basebugbunty', network: 'default', vmTag: 'agentseal-m05-live', providerIps: ['104.18.10.66'] });
  assert.ok(plan.some((rule) => rule.direction === 'EGRESS' && rule.action === 'DENY' && rule.priority < 65534));
  assert.ok(plan.some((rule) => rule.direction === 'EGRESS' && rule.action === 'DENY' && rule.destinationRanges?.includes('::/0')), 'IPv6 must be denied as well as IPv4');
  assert.ok(plan.some((rule) => rule.direction === 'EGRESS' && rule.action === 'DENY' && rule.destinationRanges?.includes('fd20:ce::254/128')), 'the IPv6 metadata endpoint must be explicitly blocked');
  assert.ok(plan.some((rule) => rule.direction === 'EGRESS' && rule.action === 'ALLOW' && rule.destinationRanges.includes('104.18.10.66/32') && rule.allowed.some((item) => item.ports?.includes('443'))));
  assert.ok(plan.some((rule) => rule.direction === 'INGRESS' && rule.action === 'ALLOW' && rule.sourceRanges.includes('35.235.240.0/20') && rule.allowed.some((item) => item.ports?.includes('22'))));
  assert.ok(plan.some((rule) => rule.direction === 'INGRESS' && rule.action === 'DENY' && rule.sourceRanges.includes('0.0.0.0/0') && rule.denied.some((item) => item.ports?.includes('22'))));
});

test('VM host firewall keeps every provider A record reachable, permits only loopback local RPC, and denies metadata and all other egress', () => {
  const script = buildHostFirewallCommand(['104.18.10.66', '104.18.11.66'], 'ASLDEADBEEF')[2];
  assert.ok(script.includes('iptables -N ASLDEADBEEF'));
  assert.ok(script.includes('-I OUTPUT 1 -m owner --uid-owner 10001 -j ASLDEADBEEF'));
  assert.ok(script.includes('-A ASLDEADBEEF -d 169.254.169.254 -j REJECT'));
  assert.ok(script.includes('ip6tables -N ASLDEADBEEF'));
  assert.ok(script.includes('-d fd20:ce::254/128 -j REJECT'));
  assert.ok(script.includes('ip6tables -A ASLDEADBEEF -j REJECT'));
  assert.ok(script.includes('-A ASLDEADBEEF -p udp --dport 53 -j REJECT'));
  assert.ok(script.includes('-A ASLDEADBEEF -p tcp --dport 53 -j REJECT'));
  assert.ok(script.includes('-A ASLDEADBEEF -p tcp -d 127.0.0.1 --dport 49375 -j ACCEPT'));
  assert.ok(script.includes('-A ASLDEADBEEF -o lo -p tcp -s 127.0.0.1 --sport 49375 -j ACCEPT'));
  const firstProvider = script.indexOf("-A ASLDEADBEEF -p tcp -d '104.18.10.66' --dport 443");
  const secondProvider = script.indexOf("-A ASLDEADBEEF -p tcp -d '104.18.11.66' --dport 443");
  const catchAll = script.indexOf('-A ASLDEADBEEF -j REJECT');
  assert.ok(firstProvider >= 0 && secondProvider > firstProvider && catchAll > secondProvider);
  assert.equal(script.includes('iptables -F OUTPUT'), false, 'the runner must not erase unrelated host firewall policy');
});

test('VM host firewall accepts the runner-generated lowercase hexadecimal chain suffix', () => {
  const script = buildHostFirewallCommand(['104.18.10.66', '104.18.11.66'], 'ASL137c57d3b03f')[2];
  assert.ok(script.includes('iptables -N ASL137c57d3b03f'));
  assert.ok(script.includes('ip6tables -N ASL137c57d3b03f'));
});

test('staged paths reject traversal, credentials, sockets, and protected host paths', () => {
  for (const path of ['../outside.py', '/etc/passwd', '.env', 'src/.env.local', 'id_rsa', '.ssh/id_ed25519', 'var/run/docker.sock', 'node_modules/secret.txt']) {
    assert.throws(() => validateStagedFilePath(path), new RegExp('unsafe|excluded|protected', 'i'));
  }
  assert.equal(validateStagedFilePath('src/sample.py'), 'src/sample.py');
});

test('before and after file content produces a deterministic reviewable unified diff', () => {
  assert.equal(buildUnifiedDiff('sample.py', 'return False\n', 'return True\n'), '--- a/sample.py\n+++ b/sample.py\n@@ -1,1 +1,1 @@\n-return False\n+return True\n');
  assert.throws(() => buildUnifiedDiff('.env', 'secret', 'changed'), /credential/i);
});

test('Node bootstrap verifies the downloaded archive filename against the upstream checksum manifest', () => {
  assert.equal(buildNodeChecksumCommand('v22.18.0'), 'grep " node-v22.18.0-linux-x64.tar.xz$" SHASUMS256.txt | sed "s|node-v22.18.0-linux-x64.tar.xz|node.tar.xz|" | sha256sum --check --status');
  assert.throws(() => buildNodeChecksumCommand('v22.18.0; touch /tmp/bad'), /version/i);
});

test('an empty pre-cleanup evidence directory verifies as an empty manifest', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agentseal-empty-evidence-'));
  try { assert.equal(await verifyEvidenceManifest(directory, '\n'), true); }
  finally { await rm(directory, { recursive: true, force: true }); }
});

test('delete response is verified by inventory when gcloud reports nonzero after deleting the resource', () => {
  assert.equal(isDeleteConfirmedByInventory({ code: 1, stdout: '', stderr: 'Deleted resource.' }, { code: 0, stdout: '' }), true);
  assert.equal(isDeleteConfirmedByInventory({ code: 1, stdout: '', stderr: 'operation failed' }, { code: 0, stdout: 'resource-name\n' }), false);
  assert.equal(isDeleteConfirmedByInventory({ code: 1, stdout: '' ,stderr: '' }, { code: 1, stdout: '' }), false);
});

test('bootstrap readiness is confirmed from a host-visible serial signal before SSH connects', () => {
  assert.equal(isBootstrapReady('startup log\nAGENTSEAL_BOOTSTRAP_READY\n'), true);
  assert.equal(isBootstrapReady('2026-12-03T13:16:51Z vm google_metadata_script_runner: AGENTSEAL_BOOTSTRAP_READY'), true);
  assert.equal(isBootstrapReady('2026-12-03T13:16:51Z vm google_metadata_script_runner: AGENTSEAL_BOOTSTRAP_READY\r\r\n'), true);
  assert.equal(isBootstrapReady('startup log\nOpenSSH server restarting\n'), false);
});

test('IAP transport pins the SSH host key fingerprint emitted by the VM bootstrap', () => {
  const identity = { fingerprint: 'SHA256:AbCdEf0123456789+/=', keyType: 'ssh-ed25519', publicKey: 'AAAAC3NzaC1lZDI1NTE5AAAAIA==' };
  assert.equal(parseSshHostKeyFingerprint('AGENTSEAL_SSH_HOST_KEY SHA256:AbCdEf0123456789+/= ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA==\r\r\n'), 'SHA256:AbCdEf0123456789+/= ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA==');
  assert.equal(parseSshHostKeyFingerprint('startup complete without a host key marker'), undefined);
  assert.deepEqual(buildPinnedHostKeyFlags(identity, 'C:/tmp/known_hosts', 'win32'), ['--ssh-flag=-batch', '--ssh-flag=-hostkey', '--ssh-flag=SHA256:AbCdEf0123456789+/=']);
  assert.deepEqual(buildPinnedHostKeyFlags(identity, '/tmp/known_hosts', 'linux', true), ['--scp-flag=-oUserKnownHostsFile=/tmp/known_hosts', '--scp-flag=-oGlobalKnownHostsFile=/dev/null', '--scp-flag=-oStrictHostKeyChecking=yes']);
  assert.deepEqual(buildGcloudExecutable('win32', { LOCALAPPDATA: 'C:/sdkroot' }), {
    command: 'C:\\sdkroot\\Google\\Cloud SDK\\google-cloud-sdk\\platform\\bundledpython\\python.exe',
    prefixArgs: ['-S', 'C:\\sdkroot\\Google\\Cloud SDK\\google-cloud-sdk\\lib\\gcloud.py'],
    env: { CLOUDSDK_ROOT_DIR: 'C:\\sdkroot\\Google\\Cloud SDK\\google-cloud-sdk', CLOUDSDK_PYTHON_ARGS: '-S', CLOUDSDK_GSUTIL_PYTHON: 'C:\\sdkroot\\Google\\Cloud SDK\\google-cloud-sdk\\platform\\bundledpython\\python.exe' },
  });
});
