import { createCipheriv, createDecipheriv, createHash, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ZERO_DIGEST = '0'.repeat(64);
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export interface RecorderEventInput {
  kind: 'process.exec' | 'file.write' | 'file.delete' | 'file.rename' | 'network.connect' | 'test.result' | 'heartbeat';
  pid: number;
  cgroup: string;
  executable?: string;
  argvDigest?: string;
  path?: string;
  pathDigest?: string;
  contentDigest?: string;
  destinationDigest?: string;
  protocol?: string;
  result?: string;
  privatePath?: string;
}

export interface SignedRecorderEvent {
  schema: 'agentseal.recorder.event.v1';
  tenantId: string;
  sessionId: string;
  sequence: number;
  observedAt: string;
  kind: RecorderEventInput['kind'];
  pid: number;
  cgroup: string;
  executable?: string;
  argvDigest?: string;
  path?: string;
  pathDigest?: string;
  contentDigest?: string;
  destinationDigest?: string;
  protocol?: string;
  result?: string;
  previousDigest: string;
  digest: string;
  signature: string;
}

export interface SignedEvidenceBatch {
  schema: 'agentseal.recorder.batch.v1';
  id: string;
  tenantId: string;
  sessionId: string;
  firstSequence: number;
  lastSequence: number;
  count: number;
  merkleRoot: string;
  previousBatchDigest: string;
  previousEventDigest: string;
  rawEvidenceDigest?: string;
  events: SignedRecorderEvent[];
  digest: string;
  signature: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function eventBody(event: Omit<SignedRecorderEvent, 'digest' | 'signature'>): string {
  return `agentseal:event:v1\0${canonicalJson(event)}`;
}

function merkleRoot(events: SignedRecorderEvent[]): string {
  if (!events.length) throw new Error('Cannot create an empty evidence batch.');
  let level: Buffer<ArrayBufferLike>[] = events.map((event) => createHash('sha256').update(Buffer.concat([Buffer.from([0]), Buffer.from(event.digest, 'hex')])).digest());
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index]!;
      const right = level[index + 1];
      next.push(createHash('sha256').update(Buffer.concat([Buffer.from([1]), left, ...(right ? [right] : [])])).digest());
    }
    level = next;
  }
  return level[0]!.toString('hex');
}

export class EncryptedEvidenceVault {
  private readonly root: string;
  private readonly key: Buffer;

  constructor(root: string, key: Buffer) {
    if (key.length !== 32) throw new Error('Evidence encryption key must be 32 bytes.');
    this.root = root;
    this.key = Buffer.from(key);
  }

  private tenantDirectory(tenantId: string): string {
    if (!tenantId || tenantId.length > 200) throw new Error('Invalid tenant scope.');
    return join(this.root, sha256(`agentseal:tenant:v1\0${tenantId}`));
  }

  private filePath(tenantId: string, batchId: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(batchId) || batchId.includes('..')) throw new Error('Invalid evidence batch identifier.');
    return join(this.tenantDirectory(tenantId), `${batchId}.evidence`);
  }

  async append(tenantId: string, batch: SignedEvidenceBatch): Promise<void> {
    if (batch.tenantId !== tenantId) throw new Error('Evidence tenant scope mismatch.');
    const file = this.filePath(tenantId, batch.id);
    await mkdir(this.tenantDirectory(tenantId), { recursive: true, mode: 0o700 });
    try {
      const existing = await this.read(tenantId, batch.id);
      if (existing.digest !== batch.digest) throw new Error('Evidence batch idempotency conflict.');
      return;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('not found')) throw error;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`${tenantId}\0${batch.id}`));
    const ciphertext = Buffer.concat([cipher.update(canonicalJson(batch), 'utf8'), cipher.final()]);
    const envelope = JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temporary, envelope, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { await rename(temporary, file); }
    catch (error) {
      const existing = await this.read(tenantId, batch.id).catch(() => undefined);
      if (existing?.digest !== batch.digest) throw error;
    }
  }

  async appendRawEvidence(tenantId: string, sessionId: string, batchId: string, rawEvidenceDigest: string, rawEvidence: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !/^[A-Za-z0-9_-]{1,128}$/.test(batchId) || !/^[a-f0-9]{64}$/.test(rawEvidenceDigest) || sha256(rawEvidence) !== rawEvidenceDigest) throw new Error('Raw evidence digest or scope is invalid.');
    await mkdir(this.tenantDirectory(tenantId), { recursive: true, mode: 0o700 });
    const file = join(this.tenantDirectory(tenantId), `${batchId}.raw.evidence`);
    const associatedData = Buffer.from(`${tenantId}\0${sessionId}\0${batchId}\0${rawEvidenceDigest}`);
    try {
      const existing = await this.readRawEvidence(tenantId, sessionId, batchId, rawEvidenceDigest);
      if (existing !== rawEvidence) throw new Error('Raw evidence batch idempotency conflict.');
      return;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('not found')) throw error;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(associatedData);
    const ciphertext = Buffer.concat([cipher.update(rawEvidence, 'utf8'), cipher.final()]);
    const envelope = JSON.stringify({ version: 1, rawEvidenceDigest, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temporary, envelope, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { await rename(temporary, file); }
    catch (error) {
      const existing = await this.readRawEvidence(tenantId, sessionId, batchId, rawEvidenceDigest).catch(() => undefined);
      if (existing !== rawEvidence) throw error;
    }
  }

  async readRawEvidence(tenantId: string, sessionId: string, batchId: string, rawEvidenceDigest: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !/^[A-Za-z0-9_-]{1,128}$/.test(batchId) || !/^[a-f0-9]{64}$/.test(rawEvidenceDigest)) throw new Error('Invalid raw evidence scope.');
    const file = join(this.tenantDirectory(tenantId), `${batchId}.raw.evidence`);
    let raw: string;
    try { raw = await readFile(file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Raw evidence not found.'); throw error; }
    const envelope = JSON.parse(raw) as { version: number; rawEvidenceDigest: string; iv: string; tag: string; ciphertext: string };
    if (envelope.version !== 1 || envelope.rawEvidenceDigest !== rawEvidenceDigest) throw new Error('Raw evidence envelope mismatch.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${tenantId}\0${sessionId}\0${batchId}\0${rawEvidenceDigest}`));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8');
    if (sha256(plaintext) !== rawEvidenceDigest) throw new Error('Raw evidence digest verification failed.');
    return plaintext;
  }

  async read(tenantId: string, batchId: string): Promise<SignedEvidenceBatch> {
    const file = this.filePath(tenantId, batchId);
    let raw: string;
    try { raw = await readFile(file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Evidence batch not found.'); throw error; }
    const envelope = JSON.parse(raw) as { version: number; iv: string; tag: string; ciphertext: string };
    if (envelope.version !== 1) throw new Error('Unsupported evidence envelope version.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${tenantId}\0${batchId}`));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8');
    const batch = JSON.parse(plaintext) as SignedEvidenceBatch;
    if (batch.id !== batchId || batch.tenantId !== tenantId) throw new Error('Evidence envelope scope mismatch.');
    return batch;
  }

  async list(tenantId: string): Promise<string[]> {
    let names: string[];
    try { names = await readdir(this.tenantDirectory(tenantId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    return names.filter((name) => /^[A-Za-z0-9_-]{1,128}\.evidence$/.test(name)).map((name) => name.slice(0, -'.evidence'.length)).sort();
  }
}

export const MAX_SIGNED_BATCH_EVENTS = 1000;

export function createRecorder(input: { tenantId: string; sessionId: string; signingPrivateKey: KeyObject; vault: EncryptedEvidenceVault; clock?: () => Date }): {
  record(event: RecorderEventInput): Promise<SignedRecorderEvent>;
  heartbeat(pid: number, cgroup: string): Promise<SignedRecorderEvent>;
  flush(options?: { rawEvidenceDigest?: string }): Promise<SignedEvidenceBatch>;
  events(): readonly SignedRecorderEvent[];
} {
  if (!input.tenantId || !/^[A-Za-z0-9_-]{1,128}$/.test(input.sessionId)) throw new Error('Invalid recorder tenant or session.');
  const clock = input.clock ?? (() => new Date());
  const events: SignedRecorderEvent[] = [];
  let nextSequence = 1;
  let lastEventDigest = ZERO_DIGEST;
  let lastBatchDigest = ZERO_DIGEST;
  return {
    async record(source) {
      if (!Number.isSafeInteger(source.pid) || source.pid < 0 || !source.cgroup.startsWith('/')) throw new Error('Recorder event is missing a valid process scope.');
      const body: Omit<SignedRecorderEvent, 'digest' | 'signature'> = {
        schema: 'agentseal.recorder.event.v1', tenantId: input.tenantId, sessionId: input.sessionId,
        sequence: nextSequence, observedAt: clock().toISOString(), kind: source.kind, pid: source.pid, cgroup: source.cgroup,
        ...(source.executable ? { executable: source.executable } : {}), ...(source.argvDigest ? { argvDigest: source.argvDigest } : {}),
        ...(source.path ? { path: source.path } : {}), ...(source.pathDigest ? { pathDigest: source.pathDigest } : {}),
        ...(source.contentDigest ? { contentDigest: source.contentDigest } : {}), ...(source.destinationDigest ? { destinationDigest: source.destinationDigest } : {}),
        ...(source.protocol ? { protocol: source.protocol } : {}), ...(source.result ? { result: source.result } : {}),
        previousDigest: lastEventDigest,
      };
      const digest = sha256(eventBody(body));
      const event: SignedRecorderEvent = { ...body, digest, signature: sign(null, Buffer.from(digest, 'hex'), input.signingPrivateKey).toString('base64') };
      if (events.length >= MAX_SIGNED_BATCH_EVENTS) throw new Error('Recorder batch is full; flush it before recording more events.');
      events.push(event);
      nextSequence += 1;
      lastEventDigest = digest;
      return event;
    },
    async heartbeat(pid, cgroup) { return this.record({ kind: 'heartbeat', pid, cgroup }); },
    async flush(options = {}) {
      if (!events.length) throw new Error('No recorder events are available to flush.');
      if (events.length > MAX_SIGNED_BATCH_EVENTS) throw new Error('Recorder batch exceeds the signed batch limit.');
      const batchBody = {
        schema: 'agentseal.recorder.batch.v1' as const,
        id: `${input.sessionId}_${events[0]!.sequence}_${events.at(-1)!.sequence}`,
        tenantId: input.tenantId, sessionId: input.sessionId,
        firstSequence: events[0]!.sequence, lastSequence: events.at(-1)!.sequence, count: events.length,
        merkleRoot: merkleRoot(events), previousBatchDigest: lastBatchDigest,
        previousEventDigest: events[0]!.previousDigest, events: [...events],
        ...(options.rawEvidenceDigest ? { rawEvidenceDigest: options.rawEvidenceDigest } : {}),
      };
      const digest = sha256(`agentseal:batch:v1\0${canonicalJson(batchBody)}`);
      const batch: SignedEvidenceBatch = { ...batchBody, digest, signature: sign(null, Buffer.from(digest, 'hex'), input.signingPrivateKey).toString('base64') };
      await input.vault.append(input.tenantId, batch);
      lastBatchDigest = digest;
      events.splice(0, batch.count);
      return batch;
    },
    events() { return events; },
  };
}

export function verifyEventChain(events: Array<Partial<SignedRecorderEvent>>, publicKey: KeyObject, options: { previousDigest?: string; initialSequence?: number } = {}): { valid: boolean; gapAt?: number } {
  let previous = options.previousDigest ?? ZERO_DIGEST;
  let expectedSequence = options.initialSequence ?? 1;
  for (const event of events) {
    if (event.sequence !== expectedSequence) return { valid: false, gapAt: expectedSequence };
    if (event.previousDigest !== previous || !event.digest || !event.signature) return { valid: false, gapAt: expectedSequence };
    const { digest, signature, ...body } = event;
    const expectedDigest = sha256(eventBody(body as Omit<SignedRecorderEvent, 'digest' | 'signature'>));
    if (expectedDigest !== digest || !verify(null, Buffer.from(digest, 'hex'), publicKey, Buffer.from(signature, 'base64'))) return { valid: false, gapAt: expectedSequence };
    previous = digest;
    expectedSequence += 1;
  }
  return { valid: events.length > 0 };
}

export function verifySignedBatch(batch: SignedEvidenceBatch, publicKey: KeyObject): boolean {
  try {
    if (batch.count !== batch.events.length || batch.count > MAX_SIGNED_BATCH_EVENTS || batch.firstSequence !== batch.events[0]?.sequence || batch.lastSequence !== batch.events.at(-1)?.sequence) return false;
    if (batch.previousEventDigest !== batch.events[0]?.previousDigest) return false;
    if (!verifyEventChain(batch.events, publicKey, { previousDigest: batch.previousEventDigest, initialSequence: batch.firstSequence }).valid || batch.merkleRoot !== merkleRoot(batch.events)) return false;
    const { digest, signature, ...body } = batch;
    const expected = sha256(`agentseal:batch:v1\0${canonicalJson(body)}`);
    return digest === expected && verify(null, Buffer.from(digest, 'hex'), publicKey, Buffer.from(signature, 'base64'));
  } catch { return false; }
}

export function evaluateRecorderHealth(input: { lastHeartbeatMs: number; nowMs: number; heartbeatTimeoutMs: number; droppedEvents: number }): { healthy: boolean; stopExecution: boolean; releaseAllowed: boolean; reason?: 'heartbeat_stale' | 'events_dropped' } {
  if (input.droppedEvents > 0) return { healthy: false, stopExecution: true, releaseAllowed: false, reason: 'events_dropped' };
  if (input.nowMs - input.lastHeartbeatMs > input.heartbeatTimeoutMs) return { healthy: false, stopExecution: true, releaseAllowed: false, reason: 'heartbeat_stale' };
  return { healthy: true, stopExecution: false, releaseAllowed: true };
}

export function createRecorderWatchdog(input: {
  heartbeatTimeoutMs: number;
  stopExecution(): Promise<boolean>;
  now?: () => number;
}): {
  heartbeat(): void;
  reportDroppedEvents(count?: number): Promise<ReturnType<typeof evaluateRecorderHealth>>;
  tick(): Promise<ReturnType<typeof evaluateRecorderHealth>>;
} {
  if (!Number.isSafeInteger(input.heartbeatTimeoutMs) || input.heartbeatTimeoutMs < 1) throw new Error('Invalid recorder heartbeat timeout.');
  const now = input.now ?? Date.now;
  let lastHeartbeatMs = now();
  let droppedEvents = 0;
  let stopRequested = false;
  let stopPromise: Promise<boolean> | undefined;
  let failureReason: 'heartbeat_stale' | 'events_dropped' | undefined;
  type RecorderHealth = ReturnType<typeof evaluateRecorderHealth>;
  const health = (): RecorderHealth => stopRequested
    ? { healthy: false, stopExecution: true, releaseAllowed: false, reason: failureReason ?? 'heartbeat_stale' }
    : evaluateRecorderHealth({ lastHeartbeatMs, nowMs: now(), heartbeatTimeoutMs: input.heartbeatTimeoutMs, droppedEvents });
  const tick = async (): Promise<RecorderHealth> => {
    const current = health();
    if (!current.stopExecution) return current;
    if (!stopRequested) {
      stopRequested = true;
      failureReason = current.reason;
      stopPromise = input.stopExecution();
    }
    if (!(await stopPromise)) throw new Error('Recorder health failed and the supervisor did not confirm task shutdown.');
    return { healthy: false, stopExecution: true, releaseAllowed: false, reason: failureReason ?? 'heartbeat_stale' };
  };
  return {
    heartbeat() { if (!stopRequested) lastHeartbeatMs = now(); },
    async reportDroppedEvents(count = 1) {
      if (!Number.isSafeInteger(count) || count < 1) throw new Error('Dropped event count must be a positive integer.');
      droppedEvents += count;
      return tick();
    },
    tick,
  };
}

export function canReleaseEvidence(input: { recorderHealthy: boolean; coverageComplete: boolean; consensus: 'PENDING' | 'MISSING' | 'VERIFIED' | 'MISMATCH' }): boolean {
  return input.recorderHealthy && input.coverageComplete && input.consensus === 'VERIFIED';
}

export interface HcsConsensusReceipt { topicId: string; sequenceNumber: number; consensusTimestamp: string; message: string; transactionId: string }
export interface HcsCommitmentAdapter {
  submit(topicId: string, message: string): Promise<HcsConsensusReceipt>;
  verifyReceipt(receipt: HcsConsensusReceipt, expected: { topicId: string; message: string }): Promise<boolean>;
}

export function createHcsCommitmentPublisher(adapter: HcsCommitmentAdapter | undefined, topicId?: string): {
  submit(commitment: ReturnType<typeof toPublicCommitment>): Promise<HcsConsensusReceipt>;
  verify(receipt: HcsConsensusReceipt | undefined, expected: ReturnType<typeof toPublicCommitment>): Promise<boolean>;
} {
  return {
    async submit(commitment) {
      if (!adapter || !topicId) throw new Error('HCS commitment publisher is not configured.');
      return adapter.submit(topicId, canonicalJson(commitment));
    },
    async verify(receipt, expected) {
      if (!adapter || !topicId || !receipt || !expected) return false;
      try {
        if (receipt.topicId !== topicId || receipt.message !== canonicalJson(expected)) return false;
        const decoded = JSON.parse(receipt.message) as ReturnType<typeof toPublicCommitment>;
        if (canonicalJson(decoded) !== canonicalJson(expected)) return false;
        return await adapter.verifyReceipt(receipt, { topicId, message: receipt.message });
      } catch { return false; }
    },
  };
}

export function toPublicCommitment(batch: SignedEvidenceBatch): { sessionCommitment: string; firstSequence: number; lastSequence: number; count: number; batchRoot: string; previousBatchDigest: string } {
  return {
    sessionCommitment: sha256(`agentseal:session:v1\0${batch.sessionId}`),
    firstSequence: batch.firstSequence, lastSequence: batch.lastSequence, count: batch.count, batchRoot: batch.merkleRoot, previousBatchDigest: batch.previousBatchDigest,
  };
}
