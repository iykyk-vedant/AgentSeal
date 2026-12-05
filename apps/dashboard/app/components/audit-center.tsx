'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BadgeCheck, CheckCircle2, RotateCw, Shield, XCircle } from 'lucide-react';

type Audit = {
  reportId: string; taskId: string; projectId: string; projectName: string; taskState: string;
  reportDigest: string; patchDigest: string; policyVersion: string; score: number;
  evidenceComplete: boolean; commitmentState: string;
  mandatoryChecks: Array<{ id: string; state: string }>;
  findings: Array<{ id: string; severity: string; title: string }>;
  summary: string; status: 'READY' | 'BLOCKED'; createdAt: string;
};

export function AuditCenter({ approvalsOnly }: { approvalsOnly: boolean }) {
  const [audits, setAudits] = useState<Audit[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState<string[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/audits', { cache: 'no-store' });
      const payload = await response.json() as { audits?: Audit[]; error?: { message?: string } };
      if (!response.ok || !payload.audits) throw new Error(payload.error?.message ?? 'Audit data could not be loaded.');
      setAudits(payload.audits);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Audit data could not be loaded.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function approve(audit: Audit) {
    setError(''); setBusy(true);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(audit.taskId)}/approve`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reportDigest: audit.reportDigest, patchDigest: audit.patchDigest, acknowledged: true }),
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? 'Approval was rejected by the API.');
      setApproved((current) => [...current, audit.reportId]);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Approval failed.'); }
    finally { setBusy(false); }
  }

  async function reject(audit: Audit) {
    setError(''); setBusy(true);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(audit.taskId)}/reject`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? 'Rejection was refused by the API.');
      setRejected((current) => [...current, audit.taskId]);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Rejection failed.'); }
    finally { setBusy(false); }
  }

  const visible = (audits ?? []).filter((audit) => !approvalsOnly || (audit.status === 'READY' && audit.taskState === 'REVIEW_REQUIRED'));
  return <section className="page-wrap audit-page" aria-labelledby="audit-page-title">
    <div className="page-heading"><div><p className="eyebrow">Independent review</p><h1 id="audit-page-title">{approvalsOnly ? 'Approvals' : 'Audit center'}</h1><p className="page-description">{approvalsOnly ? 'Review eligible reports and explicitly acknowledge the exact report and patch digests.' : 'Inspect trusted audit reports, evidence readiness, policy checks and findings.'}</p></div><button className="button button-secondary" type="button" onClick={() => void load()} disabled={busy}><RotateCw size={15} aria-hidden="true"/>Refresh</button></div>
    {error && <p className="audit-error" role="alert"><AlertCircle size={16} aria-hidden="true"/>{error}</p>}
    {busy && !audits && <p className="audit-empty" role="status">Loading audit reports…</p>}
    {!busy && !error && audits && visible.length === 0 && <section className="panel audit-empty"><Shield size={20} aria-hidden="true"/><h2>{approvalsOnly ? 'No reports are ready for approval' : 'No audit reports yet'}</h2><p>Reports appear after a frozen task is submitted to the configured trusted audit service.</p></section>}
    <div className="audit-list">{visible.map((audit) => {
      const canApprove = audit.status === 'READY' && audit.evidenceComplete && audit.commitmentState === 'VERIFIED' && audit.mandatoryChecks.length > 0 && audit.mandatoryChecks.every((check) => check.state === 'PASS') && audit.findings.every((finding) => finding.severity !== 'CRITICAL') && audit.taskState === 'REVIEW_REQUIRED';
      const canReject = ['REVIEW_REQUIRED', 'FROZEN'].includes(audit.taskState) && !approved.includes(audit.reportId) && !rejected.includes(audit.taskId);
      return <article className="panel audit-card" key={audit.reportId}>
        <div className="audit-card-heading"><div><p className="eyebrow">{audit.projectName}</p><h2>Task <code>{audit.taskId.slice(0, 8)}</code></h2></div><span className={`audit-status ${audit.status === 'READY' ? 'audit-status-ready' : 'audit-status-blocked'}`}>{audit.status === 'READY' ? 'Ready for review' : 'Blocked'}</span></div>
        <p className="audit-summary">{audit.summary || 'No summary provided.'}</p>
        <div className="audit-metrics"><span>Score <strong>{audit.score}/100</strong></span><span>Evidence <strong>{audit.evidenceComplete ? 'Complete' : 'Incomplete'}</strong></span><span>Commitment <strong>{audit.commitmentState}</strong></span><span>Policy <strong>{audit.policyVersion}</strong></span></div>
        <details className="audit-details"><summary>Checks, findings and digests</summary><ul>{audit.mandatoryChecks.map((check) => <li key={check.id}><span>{check.id}</span><strong>{check.state}</strong></li>)}</ul>{audit.findings.length > 0 && <ul>{audit.findings.map((finding) => <li key={finding.id}><span>{finding.severity}: {finding.title}</span></li>)}</ul>}<dl><div><dt>Report digest</dt><dd><code>{audit.reportDigest}</code></dd></div><div><dt>Patch digest</dt><dd><code>{audit.patchDigest}</code></dd></div></dl></details>
        {(approvalsOnly || canReject || rejected.includes(audit.taskId)) && <div className="audit-approval"><p>{rejected.includes(audit.taskId) ? 'Task changes rejected; project baseline stays unchanged.' : approvalsOnly ? (canApprove ? 'Approval records your review of this exact immutable report and patch.' : 'Approval is disabled until task state, evidence, consensus and mandatory checks are ready.') : 'Discard unapproved task changes without changing the project baseline.'}</p><div className="audit-actions">{(canReject || rejected.includes(audit.taskId)) && <button className="button button-secondary" type="button" disabled={busy || rejected.includes(audit.taskId)} onClick={() => void reject(audit)}><XCircle size={16} aria-hidden="true"/>{rejected.includes(audit.taskId) ? 'Rejected' : 'Reject changes'}</button>}{approvalsOnly && <button className="button button-primary" type="button" disabled={!canApprove || busy || approved.includes(audit.reportId) || rejected.includes(audit.taskId)} onClick={() => void approve(audit)}><BadgeCheck size={16} aria-hidden="true"/>{approved.includes(audit.reportId) ? 'Approved' : 'Approve exact digests'}</button>}</div></div>}
        <p className="audit-created"><CheckCircle2 size={14} aria-hidden="true"/> Report created {new Date(audit.createdAt).toLocaleString()}</p>
      </article>;
    })}</div>
  </section>;
}
