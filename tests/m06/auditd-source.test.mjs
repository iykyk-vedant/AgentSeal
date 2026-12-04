import assert from 'node:assert/strict';
import test from 'node:test';

const auditd = await import('../../services/recorder/src/auditd.ts').catch(() => undefined);

test('M06-T01 Linux Audit parser recognizes scoped exec, file deletion, rename, and network events only', () => {
  assert.ok(auditd, 'trusted recorder must parse Linux Audit records outside the agent sandbox');
  const lines = [
    'type=SYSCALL msg=audit(1764000000.001:51): arch=c000003e syscall=execve success=yes pid=410 exe="/usr/bin/python3" key="agentseal-job-a"',
    'type=EXECVE msg=audit(1764000000.001:51): argc=2 a0="python3" a1="/workspace/task.py"',
    'type=PATH msg=audit(1764000000.001:51): item=0 name="/workspace/task.py" nametype=NORMAL',
    'type=SYSCALL msg=audit(1764000000.002:52): arch=c000003e syscall=unlinkat success=yes pid=410 exe="/usr/bin/python3" key="agentseal-job-a"',
    'type=PATH msg=audit(1764000000.002:52): item=0 name="/workspace/old.txt" nametype=DELETE',
    'type=SYSCALL msg=audit(1764000000.003:53): arch=c000003e syscall=renameat success=yes pid=410 exe="/usr/bin/python3" key="agentseal-job-a"',
    'type=PATH msg=audit(1764000000.003:53): item=0 name="/workspace/old.txt" nametype=DELETE',
    'type=PATH msg=audit(1764000000.003:53): item=1 name="/workspace/new.txt" nametype=CREATE',
    'type=SYSCALL msg=audit(1764000000.004:54): arch=c000003e syscall=connect success=yes pid=410 exe="/usr/bin/python3" key="agentseal-job-a"',
    'type=SOCKADDR msg=audit(1764000000.004:54): saddr=020001bb7f0000010000000000000000',
    'type=SYSCALL msg=audit(1764000000.005:55): arch=c000003e syscall=execve success=yes pid=411 exe="/usr/bin/python3" key="agentseal-other"',
  ];
  const result = auditd.parseAuditdRecords(lines, {
    ruleKey: 'agentseal-job-a',
    cgroupPrefix: '/sys/fs/cgroup/agentseal/job-a',
    cgroupForPid: (pid) => pid === 410 ? '/sys/fs/cgroup/agentseal/job-a/agent' : '/sys/fs/cgroup/agentseal/job-b/agent',
  });
  assert.deepEqual(result.map((event) => event.kind), ['process.exec', 'file.delete', 'file.rename', 'network.connect']);
  assert.equal(result[0].path, '/workspace/task.py');
  assert.equal(result[0].argvDigest.length, 64);
  assert.equal(result.some((event) => event.pid === 411), false);
});

test('M06-T01 Linux Audit install and cleanup commands target only the job-specific recorder rules', () => {
  assert.ok(auditd, 'trusted recorder audit rule builder must be available');
  assert.equal(typeof auditd.buildAuditRulePlan, 'function', 'host audit rules must be explicit, scoped, and exactly removable');
  const plan = auditd.buildAuditRulePlan('agentseal-job-a');
  assert.deepEqual(plan.install.map((args) => args.slice(0, 5)), [
    ['-a', 'always,exit', '-F', 'arch=b64', '-S'],
    ['-a', 'always,exit', '-F', 'arch=b64', '-S'],
    ['-a', 'always,exit', '-F', 'arch=b64', '-S'],
    ['-a', 'always,exit', '-F', 'arch=b32', '-S'],
    ['-a', 'always,exit', '-F', 'arch=b32', '-S'],
    ['-a', 'always,exit', '-F', 'arch=b32', '-S'],
  ]);
  for (let index = 0; index < plan.install.length; index += 3) {
    assert.equal(plan.install[index][5], 'execve,execveat,creat,unlink,unlinkat,rename,renameat,renameat2,connect');
    assert.equal(plan.install[index + 1][5], 'open');
    assert.ok(plan.install[index + 1].includes('a1&0x243'));
    assert.equal(plan.install[index + 2][5], 'openat');
    assert.ok(plan.install[index + 2].includes('a2&0x243'));
  }
  assert.ok(plan.install.every((args) => !args.join(' ').includes('openat2')));
  assert.ok(plan.install.every((args) => args.at(-1) === 'agentseal-job-a'));
  assert.ok(plan.install.every((args) => args.includes('uid=10001')), 'audit rules must observe only the isolated coding-agent identity');
  assert.deepEqual(plan.remove, plan.install.map((args) => ['-d', ...args.slice(1)]), 'cleanup must exactly reverse every installed syscall filter');
  assert.throws(() => auditd.buildAuditRulePlan('not-safe;id'), /rule key/i);
});

test('M06-T01 read-only open does not masquerade as a file write when its mode argument is nonzero', () => {
  const lines = [
    'type=SYSCALL msg=audit(1764000000.010:60): syscall=open success=yes pid=410 a1=0 a2=1 key="agentseal-job-a"',
    'type=PATH msg=audit(1764000000.010:60): item=0 name="/workspace/read.txt" nametype=NORMAL',
    'type=SYSCALL msg=audit(1764000000.011:61): syscall=openat success=yes pid=410 a2=241 key="agentseal-job-a"',
    'type=PATH msg=audit(1764000000.011:61): item=0 name="/workspace/write.txt" nametype=NORMAL',
  ];
  const events = auditd.parseAuditdRecords(lines, { ruleKey: 'agentseal-job-a', cgroupPrefix: '/system.slice/agentseal-m05-task.service', cgroupForPid: () => '/system.slice/agentseal-m05-task.service' });
  assert.deepEqual(events.map((event) => [event.kind, event.path]), [['file.write', '/workspace/write.txt']]);
});

test('M06-T01 recorded Linux Audit cgroup scope is trusted when a short-lived pid has already exited', () => {
  const lines = ['type=SYSCALL msg=audit(1764000000.006:56): arch=c000003e syscall=execve success=yes pid=420 uid=10001 exe="/usr/bin/python3" cgroup="/system.slice/agentseal-m05-task.service" key="agentseal-job-c"'];
  const result = auditd.parseAuditdRecords(lines, {
    ruleKey: 'agentseal-job-c', cgroupPrefix: '/system.slice/agentseal-m05-task.service', cgroupForPid: () => undefined,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].cgroup, '/system.slice/agentseal-m05-task.service');
});

test('M06-T05 partial Linux Audit setup removes only rules installed by this recorder', async () => {
  const calls = [];
  const { install, remove } = auditd.buildAuditRulePlan('agentseal-job-b');
  await assert.rejects(() => auditd.applyAuditRulePlan({ install, remove }, async (args) => {
    calls.push(args);
    return { code: calls.length === 2 ? 1 : 0, stderr: 'second architecture unavailable' };
  }), /rule installation failed/i);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], remove[0]);
});
