'use client';

import { useCallback, useEffect, useState } from 'react';
import { Archive, RefreshCw, ShieldAlert } from 'lucide-react';
import { AuthenticatedShell } from './authenticated-shell';

type EvidenceSession = {
  sessionId: string; taskId: string; status: string; coverageComplete: boolean; droppedEvents: number; lastSequence: number; lastHeartbeatAt: string;
  latestBatchId?: string; latestBatchRoot?: string; commitmentState?: string; topicId?: string; topicSequence?: number; consensusTimestamp?: string;
};
type EvidenceEvent = {
  sequence: number; observedAt: string; kind: string; digest: string; previousDigest: string;
  detailStatus?: 'verified' | 'unavailable'; action?: string; processId?: number; executable?: string; outcome?: string;
  targetFingerprint?: string; destinationFingerprint?: string; contentFingerprint?: string; protocol?: string;
};

function evidenceLabel(session: EvidenceSession): string {
  if (session.status === 'INCOMPLETE' || session.droppedEvents > 0) return 'Incomplete';
  if (session.commitmentState === 'MISMATCH') return 'Commitment mismatch';
  if (session.commitmentState === 'VERIFIED') return 'Commitment verified';
  if (session.status === 'SEALED') return 'Commitment pending';
  return 'Recording';
}

function short(value: string): string { return `${value.slice(0, 8)}…${value.slice(-6)}`; }

function EvidenceVaultContent() {
  const [sessions, setSessions] = useState<EvidenceSession[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [events, setEvents] = useState<EvidenceEvent[] | null>(null);
  const [eventFailure, setEventFailure] = useState(false);
  const [eventLoading, setEventLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setFailure(false);
    try {
      const response = await fetch('/api/evidence', { cache: 'no-store' });
      if (!response.ok) throw new Error('evidence unavailable');
      const result = await response.json() as { sessions: EvidenceSession[] };
      setSessions(result.sessions);
    } catch { setFailure(true); }
    finally { setLoading(false); }
  }, []);

  const loadEvents = useCallback(async (sessionId: string) => {
    setEventLoading(true); setEventFailure(false);
    try {
      const response = await fetch(`/api/evidence/${encodeURIComponent(sessionId)}/events`, { cache: 'no-store' });
      if (!response.ok) throw new Error('events unavailable');
      const result = await response.json() as { events: EvidenceEvent[] };
      setEvents(result.events);
    } catch { setEventFailure(true); }
    finally { setEventLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setEvents(null); if (selected) void loadEvents(selected); }, [loadEvents, selected]);

  return <>
    <div className="page-heading"><div><p className="eyebrow">Security</p><h1>Evidence Vault</h1><p className="page-description">Review independent recorder coverage and evidence commitments for this workspace.</p></div><button className="button button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} aria-hidden="true"/>{loading ? 'Refreshing…' : 'Refresh'}</button></div>
    {loading && <section className="evidence-loading" aria-busy="true"><div className="skeleton-card"/><span className="sr-only">Loading evidence sessions…</span></section>}
    {failure && <section className="alert alert-error" role="alert"><div><h2>Evidence is unavailable</h2><p>The API did not return current evidence status. No sample evidence is shown.</p></div><button className="button button-secondary" onClick={() => void load()}>Retry</button></section>}
    {!loading && !failure && sessions?.length === 0 && <section className="panel evidence-empty"><Archive size={24} aria-hidden="true"/><h2>No recorder evidence yet</h2><p>Evidence appears after a supervised run has an independent recorder. A task log by itself is not independent evidence.</p><p className="evidence-note"><ShieldAlert size={16} aria-hidden="true"/>HCS verification is distinct from task approval and must be confirmed against the network Mirror Node.</p></section>}
    {!loading && !failure && sessions && sessions.length > 0 && <section className="panel evidence-panel"><div className="panel-heading"><div><h2>Recorder sessions</h2><p>Events listed here omit source text, paths, and command arguments.</p></div></div><div className="table-scroll" role="region" aria-label="Recorder evidence sessions" tabIndex={0}><table className="evidence-table"><thead><tr><th>Session</th><th>Coverage</th><th>Events</th><th>HCS commitment</th><th>Action</th></tr></thead><tbody>{sessions.map((session) => <tr key={session.sessionId}><th scope="row"><code>{short(session.sessionId)}</code><small>Task {short(session.taskId)}</small></th><td><span className={`evidence-status ${session.status === 'INCOMPLETE' ? 'evidence-status-danger' : session.commitmentState === 'VERIFIED' ? 'evidence-status-verified' : ''}`}>{evidenceLabel(session)}</span><small>{session.droppedEvents} dropped · {session.coverageComplete ? 'coverage complete' : 'coverage open'}</small></td><td>{session.lastSequence.toLocaleString()}</td><td>{session.topicId && session.topicSequence ? <code>{session.topicId} · {session.topicSequence}</code> : 'Not verified'}{session.consensusTimestamp && <small>{session.consensusTimestamp}</small>}</td><td><button className="button button-secondary evidence-view" onClick={() => setSelected(session.sessionId)} aria-pressed={selected === session.sessionId}>View events</button></td></tr>)}</tbody></table></div></section>}
    {selected && <section className="panel evidence-events" aria-labelledby="evidence-events-title"><div className="panel-heading"><div><h2 id="evidence-events-title">Observed agent activity</h2><p>Session {short(selected)} · details come from signature-verified recorder events. Paths, source text, and command arguments stay private.</p></div><button className="button button-secondary" onClick={() => void loadEvents(selected)} disabled={eventLoading}>Refresh events</button></div>
      {eventLoading && <p role="status">Loading event metadata…</p>}{eventFailure && <div className="alert alert-error" role="alert"><p>Event metadata could not be loaded.</p><button className="button button-secondary" onClick={() => void loadEvents(selected)}>Retry</button></div>}
      {!eventLoading && !eventFailure && events?.length === 0 && <p className="empty-inline">No event metadata has been exported.</p>}
      {!eventLoading && !eventFailure && events && events.length > 0 && <div className="table-scroll" role="region" aria-label="Observed agent activity" tabIndex={0}><table className="evidence-table"><thead><tr><th>Sequence</th><th>Observed</th><th>Recorded action</th><th>Recorder details</th><th>Outcome</th><th>Digest</th></tr></thead><tbody>{events.map((event) => <tr key={event.sequence}><td>{event.sequence}</td><td>{new Date(event.observedAt).toLocaleString()}</td><td><strong>{event.detailStatus === 'verified' ? event.action : `${event.kind} · details unavailable`}</strong><small>{event.kind}</small></td><td>{event.detailStatus === 'verified' ? <><small>{event.executable ? `Executable: ${event.executable} · ` : ''}process ${event.processId}</small>{event.protocol && <small>Protocol: {event.protocol}</small>}{event.targetFingerprint && <small>Target fingerprint: <code>{short(event.targetFingerprint)}</code></small>}{event.destinationFingerprint && <small>Destination fingerprint: <code>{short(event.destinationFingerprint)}</code></small>}{event.contentFingerprint && <small>Content fingerprint: <code>{short(event.contentFingerprint)}</code></small>}</> : <small>Signed event details could not be verified from retained evidence.</small>}</td><td>{event.detailStatus === 'verified' ? event.outcome ?? 'Not recorded' : 'Unverified'}</td><td><code>{short(event.digest)}</code></td></tr>)}</tbody></table></div>}
    </section>}
  </>;
}

export function EvidenceVaultPage() { return <AuthenticatedShell><EvidenceVaultContent/></AuthenticatedShell>; }
